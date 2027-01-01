// -----------------------------------------------------------------------------
// The best-effort HEOS CLI session of one AVR (port 1255), entirely separate
// from (and never allowed to affect the reachability of) its legacy Telnet
// session in ./session.js: a non-HEOS model, or one with the HEOS CLI port
// firewalled, simply never confirms a `pid` and every HEOS-routed command
// transparently falls back to the legacy Telnet one (see ./commands.js).
//
// Once a `pid` is matched, HEOS is the authoritative source for the playback
// state and "Now playing" (the legacy NSE0/NSE1/NSE2 lines generally don't
// fire for HEOS-managed playback, per real-hardware feedback), and for
// volume/mute only while Telnet is down — a HEOS-only speaker (Denon Home,
// HEOS 1/3/5...) that has no "AVR Control" service at all.
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import { createHeosClient } from '../heos/client.js';
import {
  buildGetPlayersCommand,
  buildGetPlayStateCommand,
  buildGetNowPlayingMediaCommand,
  buildRegisterForChangeEventsCommand,
  buildGetVolumeCommand,
  buildGetMuteCommand,
  findPlayerIdByIp,
  heosPlayStateToPlaybackState,
  heosMuteStateToBoolean,
  parseNowPlayingMedia,
  parseNowPlayingArtwork,
  buildSetVolumeCommand,
  isCommandUnderProcess,
  HEOS_EVENT,
} from '../heos/protocol.js';
import { createAdBreakController } from '../adbreak/index.js';
import { FEATURE, STATE, featureExternalId } from './features.js';
import {
  getHeos,
  getSession,
  notifyStateChange,
  sessionIds,
  timing,
  updateState,
} from './registry.js';
import { DeadlineError, currentDeadline, deadlineError, timeLeft } from './deadline.js';
import { HEOS_PLAY_STATE_KEY, HEOS_RADIO_KEY, noteHeosCommand } from './takeover.js';

const logger = createLogger({ name: 'avr' });

// Pseudo state key notified (never cached) with the outcome of a
// browse/play_stream: 'ok' | 'fail'. ./announcements.js listens to it to
// restore the previous state at once when HEOS refuses a stream.
export const STREAM_RESULT_KEY = 'heos_stream_result';
// The `mid` of every get_now_playing_media answer (a URL for a stream), for
// ./announcements.js to know when HEOS plays its stream, or something else.
export const NOW_PLAYING_MID_KEY = 'heos_now_playing_mid';

// What the HEOS side knows of this receiver, for the transport badge
// (./transport.js): not connected yet, connected and matched to our IP, or
// connected but listing no player at our IP (multi-NIC / IP mismatch).
export const HEOS_MATCH = {
  NONE: 'none',
  MATCHED: 'matched',
  UNMATCHED: 'unmatched',
};

/** A HEOS command answered `result=fail`: `eid` and `text` as HEOS sent them. */
export class HeosCommandError extends Error {
  constructor(command, message = {}) {
    super(
      `HEOS refused ${command}: ${message.text || 'no reason given'} (eid=${message.eid ?? '?'})`,
    );
    this.name = 'HeosCommandError';
    this.command = command;
    this.eid = message.eid === undefined ? null : Number(message.eid);
    this.text = message.text ?? '';
  }
}

/** The parameters of a `heos://` command path, decoded (`browse/browse?sid=5&cid=x`). */
function commandParams(commandPath) {
  const query = String(commandPath).split('?')[1] ?? '';
  const params = {};
  for (const pair of query.split('&')) {
    const equals = pair.indexOf('=');
    if (equals > 0) {
      try {
        params[pair.slice(0, equals)] = decodeURIComponent(pair.slice(equals + 1));
      } catch {
        params[pair.slice(0, equals)] = pair.slice(equals + 1);
      }
    }
  }
  return params;
}

// The commands that act: past the deadline, their answer may be lost while
// the receiver still does it.
const ACTING_COMMANDS = new Set([
  'browse/add_to_queue',
  'browse/play_stream',
  'browse/play_input',
  'browse/play_preset',
  'player/play_queue',
]);

// The parameters a HEOS reply echoes in its `message` and that tell two
// requests of the same command apart (two browses of the same service).
// `search` and `range` are echoed too, but not always verbatim: never
// compared.
const ECHOED_PARAMS = ['pid', 'sid', 'cid', 'scid'];

/**
 * Open the HEOS session of one AVR.
 *
 * @param {object} gladys the SDK instance (publishState)
 * @param {object} device the Gladys device
 * @param {object} opts
 * @param {string} opts.host the receiver's IP, matched against HEOS players
 * @param {string} opts.zone the configured zone (HEOS player pick)
 * @param {number} [opts.port] the HEOS CLI port (tests only, against a local fake server)
 * @param {object} opts.config the normalized config (reconnect backoff)
 * @param {() => boolean} opts.isTelnetConnected whether Telnet is up (volume/mute precedence)
 * @param {(match: string) => void} [opts.onMatchChange] called when HEOS_MATCH moves
 * @param {() => boolean} [opts.expectedDisconnect] true while the HEOS socket is
 *   expected to be down (a reboot asked from Gladys, ./reboot.js): its errors
 *   are logged at info, not warn
 * @returns {{ client: object, pid: number|null, match: string, forget(id: string): void, stop(): void }}
 */
export function openHeosSession(
  gladys,
  device,
  { host, zone, config, isTelnetConnected, onMatchChange, expectedDisconnect, port },
) {
  const externalId = device.external_id;
  const session = {
    client: null,
    pid: null,
    // The `model` HEOS lists for that player ("Denon Home 150"), or null:
    // tells a HEOS-only speaker from an AVR (./speaker.js).
    model: null,
    match: HEOS_MATCH.NONE,
    // The radio now playing (its ids), '' for anything else, undefined when unknown.
    radio: undefined,
    pollTimer: null,
    // Last HEOS volume level heard (whatever the transport): the ad-break
    // ducking reads and writes the HEOS level.
    volume: null,
    // Radio ad-break detection, see src/adbreak/. `config` is kept here so
    // applyConfig() can hand it a hot-reloaded config without reconnecting.
    adBreak: null,
    config,
    // feature external_id -> last value Gladys acknowledged from the HEOS
    // side. The poll re-fetches every HEOS value whether or not it moved,
    // and Gladys core keeps NO dedup of its own: every numeric publishState
    // of a keep_history feature is one more history row (playback state
    // alone was ~2,900 rows a day per receiver), and Gladys >=5.1.2 flags
    // features past 8,640 states a day as "verbose". publishHeosState() only
    // publishes what changed — the poll still self-heals a missed event, it
    // just no longer re-writes the same value. Recorded on success only (a
    // publish that failed while the Gladys WebSocket was down is retried on
    // the next tick), dropped whenever the legacy Telnet side publishes the
    // same feature (forget()) or HEOS disconnects, so Gladys is never left on
    // a value HEOS didn't send last.
    lastPublished: new Map(),
    forget(id) {
      session.lastPublished.delete(id);
    },
    stop() {
      clearInterval(session.pollTimer);
      // First, while HEOS is still connected: a break in progress gives
      // its volume back through it.
      session.adBreak?.stop();
      session.client?.stop();
      rejectPending(new Error(`${externalId}: HEOS session stopped`));
    },
    /**
     * Send one command and resolve with its answer (the parsed line), or
     * reject with HeosCommandError (`result=fail`) or a timeout. One request
     * at a time: HEOS answers in order, and two browses of one service are
     * only told apart by the parameters it echoes back. A "command under
     * process" placeholder is skipped (the real answer follows).
     * `beforeSend` runs right before the command leaves the queue: a throw
     * rejects the request, nothing sent. `owner`: see ./takeover.js.
     */
    request(commandPath, { timeoutMs = timing.heosRequestTimeoutMs, beforeSend, owner } = {}) {
      // The deadline of a Gladys music command (./deadline.js), taken in the
      // caller's context: a request reached after it is never sent, and one
      // sent waits at most what is left of it.
      const deadline = currentDeadline();
      const run = () => {
        beforeSend?.();
        return sendAndAwait(commandPath, timeoutMs, deadline, owner);
      };
      const result = session.requestChain.then(run, run);
      // The chain only orders the requests: a failed one must not fail the next.
      session.requestChain = result.catch(() => {});
      return result;
    },
    /**
     * request(), but sent now, outside the queue: for a command that must
     * not wait behind a request a stuck HEOS never answers (system/reboot,
     * ./reboot.js). Its answer is told apart by its command name, so only
     * for a command the queue never carries.
     */
    requestNow(commandPath, { timeoutMs = timing.heosRequestTimeoutMs } = {}) {
      return sendAndAwait(commandPath, timeoutMs, currentDeadline());
    },
    requestChain: Promise.resolve(),
  };

  /** Send one command and resolve with its answer (see request()). */
  function sendAndAwait(commandPath, timeoutMs, deadline, owner) {
    return new Promise((resolve, reject) => {
      const command = String(commandPath).split('?')[0];
      const left = timeLeft(deadline);
      if (left <= 0) {
        reject(deadlineError(deadline, command));
        return;
      }
      const limitedByDeadline = left < timeoutMs;
      const waitMs = Math.max(1, Math.min(timeoutMs, left));
      const params = commandParams(commandPath);
      const entry = {
        command,
        matches: (parsed) =>
          ECHOED_PARAMS.every(
            (key) =>
              params[key] === undefined ||
              parsed.message?.[key] === undefined ||
              String(parsed.message[key]) === String(params[key]),
          ),
        resolve,
        reject,
        timer: setTimeout(() => {
          pending.delete(entry);
          reject(
            limitedByDeadline
              ? new DeadlineError(
                  `${deadline.label} did not answer ${command} in time${ACTING_COMMANDS.has(command) ? ': the music may still start' : ': stopped there, nothing was started'}`,
                )
              : new Error(`${externalId}: no HEOS answer to ${command} within ${timeoutMs} ms`),
          );
        }, waitMs),
      };
      pending.add(entry);
      if (!session.client.sendCommand(commandPath, owner)) {
        clearTimeout(entry.timer);
        pending.delete(entry);
        const error = new Error(`${externalId}: HEOS is not connected`);
        error.notSent = true;
        reject(error);
      }
    });
  }

  // Requests waiting for their answer (session.request).
  const pending = new Set();

  function rejectPending(error) {
    for (const entry of pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
  }

  /** Hand a reply to the request waiting for it; true when it was one. */
  function settlePending(parsed) {
    for (const entry of pending) {
      if (entry.command === parsed.command && entry.matches(parsed)) {
        if (isCommandUnderProcess(parsed)) {
          return true;
        }
        pending.delete(entry);
        clearTimeout(entry.timer);
        if (parsed.result === 'fail') {
          entry.reject(new HeosCommandError(parsed.command, parsed.message));
        } else {
          entry.resolve(parsed);
        }
        return true;
      }
    }
    return false;
  }

  function setMatch(match) {
    if (session.match !== match) {
      session.match = match;
      onMatchChange?.(match);
    }
  }

  function publishHeosState(id, value) {
    const key = JSON.stringify(value);
    if (session.lastPublished.get(id) === key) {
      return;
    }
    gladys
      .publishState(id, value)
      .then(() => session.lastPublished.set(id, key))
      .catch((err) => logger.error(`publishState failed for ${id}: ${err.message}`));
  }

  function publishNowPlayingMedia(parsedPayload) {
    session.adBreak.onNowPlayingMedia(parsedPayload);
    if (session.adBreak.providesNowPlaying()) {
      return; // The station's own song feed publishes the real title instead.
    }
    const media = parseNowPlayingMedia(parsedPayload);
    const artwork = parseNowPlayingArtwork(parsedPayload);
    updateState(externalId, {
      [STATE.NOW_PLAYING_TITLE]: media?.title ?? '',
      [STATE.NOW_PLAYING_ARTIST]: media?.artist ?? '',
      [STATE.NOW_PLAYING_ALBUM]: media ? artwork.album : '',
      [STATE.NOW_PLAYING_IMAGE_URL]: media ? artwork.imageUrl : '',
    });
    const id = featureExternalId(externalId, FEATURE.NOW_PLAYING);
    const nowPlaying = media ? [media.artist, media.title].filter(Boolean).join(' - ') : '';
    publishHeosState(id, { text: nowPlaying });
  }

  // Telnet's own MV/MU pushes stay authoritative for volume/mute whenever
  // that session is actually up — confirmed correct on real AVR hardware
  // regardless of source, unlike the legacy NS9x transport commands. These
  // two only ever publish while Telnet is down, which in practice means a
  // HEOS-only speaker that has no "AVR Control" service at all (port 23
  // actively refused) — see the volume/mute routing in ./commands.js.
  function publishVolume(level) {
    if (level === undefined) {
      return;
    }
    // A level HEOS sent garbled or empty is unknown, never NaN or 0 (r2 m3,
    // B3; r3 m6): the ad break then says "volume unknown".
    const number = typeof level === 'string' && level.trim() === '' ? NaN : Number(level);
    const value = Number.isFinite(number) ? Math.round(number) : null;
    session.volume = value;
    if (isTelnetConnected() || value === null) {
      return;
    }
    updateState(externalId, { [FEATURE.VOLUME]: value });
    publishHeosState(featureExternalId(externalId, FEATURE.VOLUME), value);
  }

  function publishMute(muted) {
    if (isTelnetConnected()) {
      return;
    }
    updateState(externalId, { [FEATURE.MUTE]: muted });
    publishHeosState(featureExternalId(externalId, FEATURE.MUTE), muted);
  }

  function publishPlaybackState(state) {
    session.adBreak.onPlayState(state === 'play');
    notifyStateChange(externalId, HEOS_PLAY_STATE_KEY, state);
    const value = heosPlayStateToPlaybackState(state);
    updateState(externalId, { [FEATURE.PLAYBACK_STATE]: value });
    publishHeosState(featureExternalId(externalId, FEATURE.PLAYBACK_STATE), value);
  }

  function refreshAll(pid) {
    session.client.sendCommand(buildGetPlayStateCommand(pid));
    session.client.sendCommand(buildGetNowPlayingMediaCommand(pid));
    session.client.sendCommand(buildGetVolumeCommand(pid));
    session.client.sendCommand(buildGetMuteCommand(pid));
  }

  session.adBreak = createAdBreakController({
    name: externalId,
    getConfig: () => session.config,
    getVolume: () => session.volume,
    setVolume: (level) => {
      if (session.pid == null || !Number.isFinite(Number(level))) {
        return false;
      }
      const sent = session.client.sendCommand(buildSetVolumeCommand(session.pid, level));
      if (sent) {
        session.volume = level;
      }
      return sent;
    },
    publishAdBreak: (inBreak) => {
      // Not deduplicated: the user can switch it, Gladys must get it back.
      const id = featureExternalId(externalId, FEATURE.AD_BREAK);
      // Kept for the "Radio ad breaks" widget, which follows it.
      updateState(externalId, { [FEATURE.AD_BREAK]: inBreak ? 1 : 0 });
      // A device created before this feature existed has to be updated
      // from Discovery first: Gladys would only reject the state.
      const features = (getSession(externalId)?.device ?? device).features;
      if (Array.isArray(features) && !features.some((f) => f.external_id === id)) {
        return;
      }
      session.forget(id);
      publishHeosState(id, inBreak ? 1 : 0);
    },
    publishAdWindow: (inWindow) => {
      const id = featureExternalId(externalId, FEATURE.AD_WINDOW);
      const features = (getSession(externalId)?.device ?? device).features;
      if (Array.isArray(features) && !features.some((f) => f.external_id === id)) {
        return; // Not updated from Discovery since the feature exists.
      }
      publishHeosState(id, inWindow ? 1 : 0);
    },
    publishNowPlaying: (text) => {
      updateState(externalId, {
        [STATE.NOW_PLAYING_TITLE]: text,
        [STATE.NOW_PLAYING_ARTIST]: '',
      });
      publishHeosState(featureExternalId(externalId, FEATURE.NOW_PLAYING), { text });
    },
  });

  const client = createHeosClient({
    host,
    port,
    reconnectIntervalSeconds: config.reconnect_interval_seconds,
    quietError: () => expectedDisconnect?.() === true,
    // A reboot asked from Gladys: retried at a fixed, short pace (the usual
    // backoff grows to 2 min) so HEOS is picked up soon after it is back.
    reconnectDelayMs: () =>
      expectedDisconnect?.() === true ? timing.heosRebootRetryMs : undefined,
    onConnect: () => {
      logger.debug(`${externalId}: HEOS CLI connected, looking up this receiver's player id`);
      session.client.sendCommand(buildGetPlayersCommand());
      session.client.sendCommand(buildRegisterForChangeEventsCommand());
    },
    onMessage: (parsed) => {
      if (settlePending(parsed)) {
        return;
      }
      if (parsed.command === 'player/get_players' && parsed.result !== 'fail') {
        const pid = findPlayerIdByIp(parsed.payload, host, zone);
        if (pid != null) {
          session.pid = pid;
          const player = (Array.isArray(parsed.payload) ? parsed.payload : []).find(
            (entry) => Number(entry?.pid) === pid,
          );
          session.model =
            typeof player?.model === 'string'
              ? [...player.model.slice(0, 256)]
                  .filter((char) => char >= ' ' && char !== '\u007f')
                  .join('')
                  .trim()
                  .slice(0, 64) || null
              : null;
          logger.info(
            `${externalId}: HEOS player id ${pid} matched to ${host} (${zone} zone)` +
              (session.model ? `, model ${session.model}` : ''),
          );
          setMatch(HEOS_MATCH.MATCHED);
          refreshAll(pid);
        } else {
          // Not an error (this device may simply not run HEOS), but worth a
          // log line — and a degraded transport badge: this is the single
          // most common reason "Speak on a speaker"/the playback buttons
          // silently do nothing. The reported IPs help spot a multi-NIC/IP
          // mismatch (the receiver advertising a different address over
          // HEOS than the one SSDP/the config gave this integration).
          const reportedIps = (parsed.payload ?? []).map((p) => p?.ip).filter(Boolean);
          logger.warn(
            `${externalId}: HEOS CLI reachable but no player matches ${host} (HEOS reports: ${
              reportedIps.length > 0 ? reportedIps.join(', ') : 'no players at all'
            })`,
          );
          setMatch(HEOS_MATCH.UNMATCHED);
        }
        return;
      }

      const isOurPlayer = session.pid != null && Number(parsed.message?.pid) === session.pid;
      if (!isOurPlayer) {
        return;
      }

      // Prefer HEOS's own real transport-state event/query over the NSE0
      // "Now Playing ..." banner heuristic (protocol.js) whenever we have
      // it: it is an actual play/pause/stop signal, not a text-banner guess.
      if (
        parsed.command === HEOS_EVENT.PLAYER_STATE_CHANGED ||
        parsed.command === 'player/get_play_state'
      ) {
        publishPlaybackState(parsed.message?.state);
        return;
      }

      if (parsed.command === 'player/get_now_playing_media') {
        publishNowPlayingMedia(parsed.payload);
        const mid = parsed.payload?.mid;
        notifyStateChange(externalId, NOW_PLAYING_MID_KEY, typeof mid === 'string' ? mid : '');
        const radio = parsed.payload?.type === 'station' ? `${parsed.payload.sid}|${mid}` : '';
        const previous = session.radio;
        session.radio = radio;
        if (radio !== previous) {
          notifyStateChange(externalId, HEOS_RADIO_KEY, radio, previous);
        }
        return;
      }

      if (parsed.command === 'player/get_volume') {
        publishVolume(parsed.message?.level);
        return;
      }

      if (parsed.command === 'player/get_mute') {
        publishMute(heosMuteStateToBoolean(parsed.message?.state));
        return;
      }

      if (parsed.command === HEOS_EVENT.PLAYER_VOLUME_CHANGED) {
        publishVolume(parsed.message?.level);
        if (parsed.message?.mute !== undefined) {
          publishMute(heosMuteStateToBoolean(parsed.message.mute));
        }
        return;
      }

      // "Speak on a speaker" fires this and never checks the reply itself —
      // sendCommand() only confirms the socket accepted the bytes, not that
      // the receiver could actually play the URL. Logging the outcome here
      // is the only way to tell "HEOS rejected the stream" (bad/unreachable
      // URL, wrong format, player busy...) apart from "played fine" — both
      // look identical from Gladys' side, since a scene logs a failed action
      // server-side and reports the scene as run regardless.
      //
      // Both branches log at `info`, not `debug`: Gladys never sets
      // LOG_LEVEL for an external integration's container (checked against
      // core's externalIntegration.buildContainerDescriptor.js), so `debug`
      // is effectively unreachable for anyone running this from the Gladys
      // UI. This line is the only confirmation a user has that HEOS actually
      // accepted the stream at all.
      if (parsed.command === 'browse/play_stream' || parsed.command === 'browse/play_preset') {
        const what =
          parsed.command === 'browse/play_stream' ? '"Speak on a speaker" stream' : 'HEOS favorite';
        if (parsed.result === 'fail') {
          logger.error(
            `${externalId}: HEOS rejected the ${what} (eid=${parsed.message?.eid}): ${parsed.message?.text}`,
          );
        } else {
          logger.info(`${externalId}: HEOS accepted the ${what}`);
        }
        if (parsed.command === 'browse/play_stream') {
          notifyStateChange(
            externalId,
            STREAM_RESULT_KEY,
            parsed.result === 'fail' ? 'fail' : 'ok',
          );
        }
        return;
      }

      // The event itself carries no track data (just the pid) — it's a
      // "something changed, go re-fetch" signal, not the data itself.
      if (parsed.command === HEOS_EVENT.PLAYER_NOW_PLAYING_CHANGED) {
        session.client.sendCommand(buildGetNowPlayingMediaCommand(session.pid));
      }
    },
    onDisconnect: () => {
      // Losing the pid just resumes the legacy-command fallback in
      // ./commands.js (and the legacy NSE0/NSE1/NSE2 precedence in
      // ./session.js) until (if ever) HEOS reconnects and re-matches.
      session.pid = null;
      // Unknown until HEOS answers again: a pending ad-break volume restore
      // waits for the real level instead of trusting a stale one.
      session.volume = null;
      session.radio = undefined;
      session.lastPublished.clear();
      setMatch(HEOS_MATCH.NONE);
      // An answer will never come on this socket: fail fast instead of
      // waiting for each timeout.
      rejectPending(new Error(`${externalId}: HEOS disconnected`));
    },
  });

  session.client = {
    ...client,
    // Every command of this receiver goes through here: the one place that
    // sees a stop or another playback, whoever sent it (./takeover.js).
    sendCommand(commandPath, owner) {
      const sent = client.sendCommand(commandPath);
      if (sent) {
        noteHeosCommand(externalId, commandPath, owner);
      }
      return sent;
    },
  };

  // Actively refresh playback state + now-playing on a timer, on top of
  // reacting to HEOS's pushed events — see timing.heosPollIntervalMs for why
  // the pushed events alone weren't enough in practice. A no-op tick (pid not
  // known yet, or the HEOS socket currently down) is harmless: sendCommand()
  // just returns false.
  session.pollTimer = setInterval(() => {
    if (session.pid != null) {
      refreshAll(session.pid);
    }
  }, timing.heosPollIntervalMs);

  return session;
}

/**
 * What the ad-break detection of one receiver knows (src/adbreak/
 * insights.js), or null without a HEOS session.
 */
export async function adBreakInsights(externalId) {
  return (await getHeos(externalId)?.adBreak?.insights()) ?? null;
}

/**
 * Hot-apply a configuration change that needs no reconnect (the ad-break
 * settings): index.js calls this from onConfigUpdated.
 */
export function applyConfig(config) {
  for (const externalId of sessionIds()) {
    const heos = getHeos(externalId);
    if (heos?.adBreak) {
      heos.config = config;
      heos.adBreak.onConfigUpdated();
    }
  }
}
