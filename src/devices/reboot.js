// -----------------------------------------------------------------------------
// "Reboot HEOS": restart the receiver's HEOS module from Gladys (the scene
// action `reboot_heos`, the device push button FEATURE.REBOOT_HEOS). The
// real-world case: Qobuz Connect stuck on the receiver, fixed by the HEOS
// reboot the HEOS app offers — now from a scene or the dashboard.
//
// HEOS CLI `heos://system/reboot` (HEOS CLI Protocol Specification, 4.1.6
// "HEOS Speaker Reboot", versions 1.10 to 1.17): reboots the HEOS device
// the controller is connected to, answers `{"command":"system/reboot",
// "result":"success"}` — the spec does not say whether that answer always
// comes before the socket drops, so a missing answer is not a failure here.
// Then the HEOS CLI connection is lost for about a minute (45 s seen on a
// Denon AVR), the music stops, and the existing reconnect of the HEOS client
// (src/denon/telnet.js, backoff from `reconnect_interval_seconds`) brings
// it back and re-matches the player id. The Denon control (Telnet, port 23:
// power, volume, inputs) is not touched by a HEOS reboot.
//
// Rules (the shared sheet of these integrations, "sensitive, off by
// default"): behind the `allow_heos_reboot` setting, off by default, read
// again from Gladys right before the command is sent; a push button on the
// device, never a switch (a "switch everything off" must not reboot
// anything); one reboot at a time per receiver (refused while one is in
// progress, and for `timing.heosRebootCooldownMs` after one was sent); the
// device badge says "HEOS is rebooting" meanwhile instead of an error
// (./transport.js), until the player id is matched again or
// `timing.heosRebootMaxMs` passed.
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import { buildRebootCommand } from '../heos/protocol.js';
import { HEOS_MATCH, HeosCommandError } from './heos-session.js';
import { getHeos, getSession, registerResetHook, timing } from './registry.js';
import { reportHealth } from './transport.js';

const logger = createLogger({ name: 'avr' });

// external_id -> { startedAt, inProgress, sawDisconnect, timer }: the last
// reboot sent to one receiver. `startedAt` is on the monotonic clock below
// (never the wall clock: a clock change must not allow or refuse a reboot).
const reboots = new Map();

// Monotonic clock, replaced by the tests.
let now = () => performance.now();

registerResetHook(() => {
  for (const record of reboots.values()) {
    clearTimeout(record.timer);
  }
  reboots.clear();
  now = () => performance.now();
});

/** Replace the clock (reset by __clearConnectionsForTesting()). */
export function __setRebootClockForTesting(clock) {
  now = clock;
}

/**
 * What is known of the last HEOS reboot of one receiver: null when none was
 * sent (since the integration started), else `{ inProgress, sinceMs }`.
 */
export function heosRebootState(externalId) {
  const record = reboots.get(externalId);
  if (!record) {
    return null;
  }
  return { inProgress: record.inProgress, sinceMs: Math.max(0, now() - record.startedAt) };
}

/** Whether a HEOS reboot sent from here is in progress (the HEOS socket is expected to drop). */
export function isHeosRebooting(externalId) {
  return reboots.get(externalId)?.inProgress === true;
}

/**
 * Send `heos://system/reboot` to one receiver, or throw naming why nothing
 * was sent. `readConfig()` resolves the live, normalized configuration,
 * read from Gladys right before the command goes out: a failed read refuses
 * the reboot. Resolves once HEOS answered (`result=success`), or when no
 * answer came within `timing.heosRebootAnswerMs` or the socket dropped
 * first (both expected of a reboot); rejects on `result=fail`.
 */
export async function rebootHeos(gladys, externalId, { readConfig }) {
  const session = getSession(externalId);
  if (!session) {
    throw new Error(`Unknown AVR "${externalId}": it is not added in Gladys or not connected`);
  }
  const previous = reboots.get(externalId);
  if (previous?.inProgress) {
    throw new Error(`${externalId}: a HEOS reboot is already in progress, nothing sent`);
  }
  if (previous && now() - previous.startedAt < timing.heosRebootCooldownMs) {
    const ago = Math.round((now() - previous.startedAt) / 1000);
    const wait = Math.ceil((timing.heosRebootCooldownMs - (now() - previous.startedAt)) / 1000);
    throw new Error(
      `${externalId}: HEOS was rebooted ${ago} s ago, wait ${wait} s before another reboot; nothing sent`,
    );
  }
  const heos = getHeos(externalId);
  if (!heos?.client?.isConnected()) {
    throw new Error(`${externalId}: cannot reboot HEOS, the HEOS connection is down; nothing sent`);
  }
  // The slot is taken before anything asynchronous: two actions fired at
  // once (a scene and the dashboard) send one command, not two.
  const record = { startedAt: now(), inProgress: true, sawDisconnect: false, timer: null };
  reboots.set(externalId, record);
  const refuse = (message) => {
    reboots.delete(externalId);
    if (previous) {
      reboots.set(externalId, previous);
    }
    throw new Error(message);
  };

  // The setting, read again now: saved off since the scene was written
  // means nothing is sent.
  let config;
  try {
    config = await readConfig();
  } catch (err) {
    refuse(
      `${externalId}: the configuration could not be read (${err.message}), HEOS reboot refused; nothing sent`,
    );
  }
  if (config?.allow_heos_reboot !== true) {
    refuse(
      `${externalId}: "Allow rebooting HEOS" is off in the configuration, HEOS reboot refused; nothing sent`,
    );
  }
  // The socket may have dropped while the configuration was read.
  if (!heos.client.isConnected()) {
    refuse(`${externalId}: cannot reboot HEOS, the HEOS connection is down; nothing sent`);
  }

  record.startedAt = now();
  reportHealth(gladys, externalId, { heosRebooting: true });
  logger.info(
    `${externalId}: HEOS reboot sent (heos://system/reboot): HEOS is away for about a minute and ` +
      'the music stops; power, volume and inputs keep working. Next reboot allowed in ' +
      `${Math.round(timing.heosRebootCooldownMs / 1000)} s.`,
  );
  record.timer = setTimeout(
    () =>
      endReboot(
        gladys,
        externalId,
        `no HEOS player matched again within ${Math.round(timing.heosRebootMaxMs / 1000)} s, the badge shows the real state`,
      ),
    timing.heosRebootMaxMs,
  );

  if (typeof heos.request === 'function') {
    try {
      await heos.request(buildRebootCommand(), { timeoutMs: timing.heosRebootAnswerMs });
      logger.info(`${externalId}: HEOS accepted the reboot`);
    } catch (err) {
      if (err instanceof HeosCommandError) {
        // HEOS said no: nothing reboots, the slot is given back.
        endReboot(gladys, externalId, `HEOS refused it: ${err.message}`);
        reboots.delete(externalId);
        throw new Error(
          `${externalId}: HEOS refused the reboot (${err.text || `eid ${err.eid}`})`,
          {
            cause: err,
          },
        );
      }
      // No answer, or the socket dropped first: both expected of a reboot.
      logger.info(
        `${externalId}: no HEOS answer to the reboot (${err.message}): expected, HEOS is restarting`,
      );
    }
    return;
  }
  if (!heos.client.sendCommand(buildRebootCommand())) {
    endReboot(gladys, externalId, 'the command could not be sent');
    reboots.delete(externalId);
    throw new Error(`Failed to send HEOS command to ${externalId}`);
  }
}

/**
 * Told by the HEOS session (./session.js) of every HEOS_MATCH change: a
 * reboot in progress ends when the player id is matched again after the
 * connection was lost.
 */
export function noteHeosMatch(gladys, externalId, match) {
  const record = reboots.get(externalId);
  if (!record?.inProgress) {
    return;
  }
  if (match === HEOS_MATCH.NONE) {
    record.sawDisconnect = true;
    return;
  }
  if (match === HEOS_MATCH.MATCHED && record.sawDisconnect) {
    endReboot(
      gladys,
      externalId,
      `HEOS is back after ${Math.round((now() - record.startedAt) / 1000)} s`,
    );
  }
}

function endReboot(gladys, externalId, why) {
  const record = reboots.get(externalId);
  if (!record?.inProgress) {
    return;
  }
  record.inProgress = false;
  clearTimeout(record.timer);
  record.timer = null;
  logger.info(`${externalId}: HEOS reboot over (${why})`);
  reportHealth(gladys, externalId, { heosRebooting: false });
}

/**
 * Forget the reboot of one receiver (device deleted), or only that it is in
 * progress (`keepCooldown`: session reopened, shutdown — the pause between
 * two reboots stays).
 */
export function forgetReboot(externalId, { keepCooldown = false } = {}) {
  const record = reboots.get(externalId);
  if (!record) {
    return;
  }
  clearTimeout(record.timer);
  record.timer = null;
  record.inProgress = false;
  if (!keepCooldown) {
    reboots.delete(externalId);
  }
}
