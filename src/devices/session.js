// -----------------------------------------------------------------------------
// The sessions of one Gladys-created AVR: the persistent legacy Telnet
// session ("AVR Control", port 23) and the best-effort HEOS one
// (./heos-session.js), opened by connectDevice() on gladys.onDeviceCreated /
// at startup, reopened by refreshDevice() on gladys.onDeviceUpdated when the
// IP changed, closed by disconnectDevice() on gladys.onDeviceDeleted.
//
// The Telnet session is push-driven: the receiver sends a line for every
// state change, from ANY controller (this integration, the physical remote,
// the Denon app...). connectDevice() seeds the initial state with one round
// of queries, then every line is parsed, cached (./registry.js) and
// republished as it arrives.
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import { createTelnetClient } from '../denon/telnet.js';
import {
  parseLine,
  buildPowerQuery,
  buildVolumeQuery,
  buildMuteQuery,
  buildSourceQuery,
  buildSoundModeQuery,
  buildMenuQuery,
  buildQuickSelectQuery,
  buildTunerQueries,
  normalizeZone,
  POWER_MODE,
} from '../denon/protocol.js';
import {
  FEATURE,
  STATE,
  STATE_ONLY_KEYS,
  featureExternalId,
  ipAddressOf,
  visibleSourceCodes,
} from './features.js';
import {
  deleteSession,
  getSession,
  hasSession,
  sessionIds,
  setSession,
  updateState,
  getState,
  timing,
} from './registry.js';
import { openHeosSession } from './heos-session.js';
import { forgetHealth, reportHealth } from './transport.js';
import { HEOS_MATCH } from './heos-session.js';
import { decideHeosOnly } from './speaker.js';
import { forgetVolume } from './control.js';
import { forgetReboot, isHeosRebooting, noteHeosMatch } from './reboot.js';
import { cancelAnnouncement } from './announcements.js';
import {
  createPowerDetector,
  forgetPower,
  forgetSavedPower,
  getPowerMode,
  notePowerReport,
} from './power.js';

const logger = createLogger({ name: 'avr' });

/**
 * The state queries for one zone, deduplicated: a secondary zone's bare
 * Z2?/Z3? answers power, volume and source at once, so it's only sent once.
 * Sound mode (MS?) is the main zone's, but reported whatever the zone — see
 * parseLine() in ../denon/protocol.js. The main zone asks both ZM? and PW?:
 * which of the two the receiver answers tells one with zones from one
 * without (./power.js).
 */
export function initialQueries(zone) {
  return [
    ...new Set([
      buildPowerQuery(zone),
      buildPowerQuery(zone, POWER_MODE.SYSTEM),
      buildVolumeQuery(zone),
      buildMuteQuery(zone),
      buildSourceQuery(zone),
      buildSoundModeQuery(),
    ]),
  ];
}

/**
 * Open the persistent sessions for one Gladys-created AVR device.
 * Idempotent: does nothing if a session is already open for this device.
 */
export function connectDevice(gladys, device, config) {
  const externalId = device.external_id;
  if (hasSession(externalId)) {
    return;
  }
  const host = ipAddressOf(device) || config.host;
  if (!host) {
    logger.warn(`No IP address known for ${externalId}, cannot connect`);
    return;
  }
  // Fixed for the lifetime of this session: index.js reconnects every
  // device when the `zone` config changes, see onConfigUpdated there.
  const zone = normalizeZone(config.zone);
  const port = config.port;

  // Declared before the Telnet client below so that its onLine handler can
  // read `heos.pid` — once HEOS has matched this receiver's player id, it
  // becomes the authoritative source for PLAYBACK_STATE/NOW_PLAYING and the
  // legacy NSE0/NSE1/NSE2 lines (which generally don't fire for HEOS-managed
  // playback anyway, per real-hardware feedback) must not overwrite it with
  // a stale or unrelated Net/USB-subsystem guess.
  let heos = null;
  // Whether `client` still is this device's live session: a session closed
  // by refreshDevice()/disconnectDevice() still emits its socket 'close'
  // (and HEOS its disconnect) a tick later — possibly after the new session
  // reported itself up — and must never move the badge of its successor.
  const isCurrent = (field, client) => getSession(externalId)?.[field] === client;

  // HEOS-only speaker (./speaker.js): what the two sessions told so far.
  const speaker = { telnetEverUp: false, refused: false, heosOnly: false, announced: false };
  // Created (or updated from Discovery) as a HEOS speaker: no power feature.
  // Its port 23 refused at start, before HEOS names the model, is expected
  // (forum topic 10722, post 39): logged at info, not as a warning.
  const powerId = featureExternalId(externalId, FEATURE.POWER);
  const savedAsSpeaker =
    Array.isArray(device.features) &&
    device.features.length > 0 &&
    !device.features.some((feature) => feature.external_id === powerId);
  function updateSpeakerMode() {
    // Sticky for the session once seen (a speaker unplugged is still a
    // speaker); only Telnet answering makes it an AVR again.
    const heosOnly =
      !speaker.telnetEverUp &&
      (speaker.heosOnly ||
        decideHeosOnly({
          telnetEverUp: speaker.telnetEverUp,
          refused: speaker.refused,
          heosMatched: heos?.match === HEOS_MATCH.MATCHED,
          model: heos?.model ?? null,
        }));
    if (heosOnly === speaker.heosOnly || !isCurrent('telnet', telnet)) {
      return;
    }
    speaker.heosOnly = heosOnly;
    setSession(externalId, { heosOnly });
    if (heosOnly) {
      // The retry scheduled before the verdict used the receiver backoff.
      telnet.retryIn(timing.heosOnlyTelnetRetryMs);
    }
    if (heosOnly && !speaker.announced) {
      speaker.announced = true;
      logger.info(
        `${externalId}: ${host} is a HEOS speaker${heos?.model ? ` (${heos.model})` : ''} without ` +
          `AVR Control (Telnet ${host}:${port} refused): volume, mute, playback and announcements ` +
          'go through HEOS; power, inputs, sound modes and the Setup menu are not available. ' +
          `Telnet is retried every ${Math.round(timing.heosOnlyTelnetRetryMs / 1000)} s.`,
      );
    }
    reportHealth(gladys, externalId, { heosOnly, host, port });
  }

  // Zones or not (./power.js): Deviceinfo.xml, /data, then what the
  // receiver answers on each connect. `telnet` is declared just below; the
  // detector only sends once the session is up.
  const power = createPowerDetector({
    externalId,
    host,
    zone,
    send: (command) => telnet.send(command),
    // Discovered by SSDP: the id is the UDN, the same receiver at any IP.
    anyHost: !/(^|:)manual:/.test(externalId),
  });

  const telnet = createTelnetClient({
    host,
    port,
    reconnectIntervalSeconds: config.reconnect_interval_seconds,
    reconnectDelayMs: () => (speaker.heosOnly ? timing.heosOnlyTelnetRetryMs : undefined),
    quietError: (err) =>
      err?.code === 'ECONNREFUSED' && !speaker.telnetEverUp && (speaker.heosOnly || savedAsSpeaker),
    onConnect: () => {
      logger.info(`${externalId}: connected (${zone} zone), seeding initial state`);
      if (speaker.heosOnly) {
        logger.info(`${externalId}: AVR Control (Telnet) answers now: every feature is back`);
      }
      speaker.telnetEverUp = true;
      speaker.refused = false;
      // Back to a receiver in one badge change (review r1, m1): heosOnly
      // goes with telnetUp in the reportHealth below.
      const wasHeosOnly = speaker.heosOnly;
      speaker.heosOnly = false;
      if (wasHeosOnly && isCurrent('telnet', telnet)) {
        setSession(externalId, { heosOnly: false });
      }
      for (const query of initialQueries(zone)) {
        telnet.send(query);
      }
      power.onConnect();
      telnet.send(buildMenuQuery());
      // Widget-only state (src/widgets/): the current Quick Select and the
      // analog tuner. A receiver without one just ignores the query.
      telnet.send(buildQuickSelectQuery(zone));
      for (const query of buildTunerQueries()) {
        telnet.send(query);
      }
      if (isCurrent('telnet', telnet)) {
        reportHealth(gladys, externalId, {
          telnetUp: true,
          telnetFailures: 0,
          heosOnly: false,
          powerUnconfirmed: null,
          host,
          port,
        });
      }
    },
    onLine: (line) => {
      power.onLine(line.trim());
      const update = parseLine(line, zone, getPowerMode(externalId));
      if (!update) {
        return;
      }
      if (update.feature === FEATURE.POWER) {
        notePowerReport(externalId, update.value);
      }
      const isNowPlayingLine =
        update.feature === STATE.NOW_PLAYING_TITLE || update.feature === STATE.NOW_PLAYING_ARTIST;
      if (heos?.pid != null && (isNowPlayingLine || update.feature === FEATURE.PLAYBACK_STATE)) {
        // HEOS is authoritative once matched — see the comment above
        // `heos`. Not even cached: the widgets read the cache too.
        return;
      }
      const changes = { [update.feature]: update.value };
      if (isNowPlayingLine) {
        // The legacy NSE lines carry no album or artwork: drop whatever a
        // previous HEOS session left, it belongs to another track.
        changes[STATE.NOW_PLAYING_ALBUM] = '';
        changes[STATE.NOW_PLAYING_IMAGE_URL] = '';
      }
      updateState(externalId, changes);

      if (STATE_ONLY_KEYS.has(update.feature)) {
        return; // Widget-only state, see STATE.
      }

      // now_playing_title/artist are cached above like any other state, but
      // never published under their own name: NOW_PLAYING is the single
      // "Artist - Title" feature actually declared in buildFeatures().
      if (isNowPlayingLine) {
        const state = getState(externalId);
        publish(gladys, heos, featureExternalId(externalId, FEATURE.NOW_PLAYING), {
          text: [state[STATE.NOW_PLAYING_ARTIST], state[STATE.NOW_PLAYING_TITLE]]
            .filter(Boolean)
            .join(' - '),
        });
        return;
      }

      const isTextFeature =
        update.feature === FEATURE.SOURCE || update.feature === FEATURE.SOUND_MODE;
      publish(
        gladys,
        heos,
        featureExternalId(externalId, update.feature),
        isTextFeature ? { text: update.value } : update.value,
      );

      // Keep FEATURE.SOURCE_INDEX in lockstep with FEATURE.SOURCE — same
      // visible-list computation buildFeatures() used to build the dropdown
      // (see visibleSourceCodes()). A code that isn't in that list (hidden by
      // source_overrides, or one the static SOURCE_CODES table doesn't know)
      // has no index to report: skip the publish rather than send a bogus
      // one, leaving the last known good index in place.
      if (update.feature === FEATURE.SOURCE) {
        const index = visibleSourceCodes(config.sourceOverrides).findIndex(
          (code) => code.value === update.value,
        );
        if (index !== -1) {
          publish(gladys, heos, featureExternalId(externalId, FEATURE.SOURCE_INDEX), index);
        }
      }
    },
    onDisconnect: (consecutiveFailures, { refused = false } = {}) => {
      power.onDisconnect();
      if (!isCurrent('telnet', telnet)) {
        return;
      }
      speaker.refused = refused;
      updateSpeakerMode();
      reportHealth(gladys, externalId, {
        telnetUp: false,
        telnetFailures: consecutiveFailures,
        host,
        port,
      });
    },
  });

  setSession(externalId, {
    telnet,
    host,
    device,
    power,
    // ./power.js: a power command the receiver did not confirm (its
    // command), or null once it reports its power again.
    reportPower: (powerUnconfirmed) =>
      reportHealth(gladys, externalId, { powerUnconfirmed, host, port }),
  });

  // A session reopened during a HEOS reboot asked from Gladys (zone or
  // port changed, review r1 m4): the badge keeps saying so.
  if (isHeosRebooting(externalId)) {
    reportHealth(gladys, externalId, { heosRebooting: true, host, port });
  }

  heos = openHeosSession(gladys, device, {
    host,
    zone,
    config,
    port: heosPortOverride(),
    isTelnetConnected: () => telnet.isConnected(),
    // A HEOS reboot asked from Gladys (./reboot.js): its socket errors are
    // expected, and the reboot ends when the player id is matched again.
    expectedDisconnect: () => isHeosRebooting(externalId),
    onMatchChange: (heosMatch) => {
      if (isCurrent('heos', heos)) {
        reportHealth(gladys, externalId, { heosMatch, host, port });
        noteHeosMatch(gladys, externalId, heosMatch);
        updateSpeakerMode();
      }
    },
  });
  setSession(externalId, { heos });
}

/** The HEOS CLI port of the tests (a local fake speaker), else the real one. */
function heosPortOverride() {
  const port = Number(process.env.DENON_HEOS_PORT);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : undefined;
}

/** Publish one legacy-Telnet-sourced state, dropping HEOS' dedup record for it. */
function publish(gladys, heos, id, value) {
  heos?.forget(id);
  gladys
    .publishState(id, value)
    .catch((err) => logger.error(`publishState failed for ${id}: ${err.message}`));
}

/**
 * `onDeviceUpdated`: reopen the session only when the device's address
 * actually changed (a new DHCP lease picked up by a Discovery scan, then
 * "Update" clicked on the device) — connectDevice() alone is idempotent and
 * would keep talking to the old IP until the container restarts. A rename or
 * a room change keeps the session as is (the new name is kept for the
 * widgets); a device that had no session yet (no IP known before) gets one.
 */
export function refreshDevice(gladys, device, config) {
  const host = ipAddressOf(device) || config.host;
  // No usable address in the update: never tear down a session that works.
  if (!host) {
    return;
  }
  if (hasSession(device.external_id) && getSession(device.external_id).host === host) {
    setSession(device.external_id, { device });
    return;
  }
  // Its saved power mode stays: only a deleted device loses it (review r3 m1).
  disconnectDevice(device.external_id, { keepSaved: true });
  connectDevice(gladys, device, config);
}

/**
 * Close and forget the persistent sessions of one device, if any — and its
 * saved power mode (./power.js), unless `keepSaved` (shutdown, config
 * change): a device deleted or moved may come back as another receiver.
 */
export function disconnectDevice(externalId, { keepSaved = false } = {}) {
  const session = getSession(externalId);
  session?.telnet?.stop();
  session?.power?.stop?.();
  session?.heos?.stop?.();
  cancelAnnouncement(externalId);
  forgetVolume(externalId);
  forgetPower(externalId);
  // A reopened session keeps the HEOS reboot in progress and the pause
  // between two reboots; a deleted device forgets them.
  forgetReboot(externalId, { keepCooldown: keepSaved });
  if (!keepSaved) {
    forgetSavedPower(externalId);
  }
  deleteSession(externalId);
  forgetHealth(externalId);
}

/** Close every open session (graceful shutdown, config change): saved power modes stay. */
export function disconnectAllDevices() {
  for (const externalId of sessionIds()) {
    disconnectDevice(externalId, { keepSaved: true });
  }
}
