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
// Denon AVR), the music stops, and the HEOS client reconnects (every
// `timing.heosRebootRetryMs` while a reboot is in progress, its usual
// backoff otherwise) and re-matches the player id. The Denon control
// (Telnet, port 23: power, volume, inputs) is not touched by a HEOS reboot.
//
// Rules (the shared sheet of these integrations, "sensitive, off by
// default"): behind the `allow_heos_reboot` setting, off by default, read
// again from Gladys right before the command is sent — and sent at once,
// outside the HEOS request queue (review r1 B1: a request left unanswered
// by a stuck HEOS, the very case, must not hold the reboot back); a push
// button on the device, never a switch (a "switch everything off" must not
// reboot anything); one reboot at a time per receiver — per host, two
// Gladys devices of one receiver share it (refused while one is in
// progress, and for `timing.heosRebootCooldownMs` after one was sent; a
// reboot sent but neither answered nor followed by a drop is "sent, not
// confirmed": the shorter `timing.heosRebootUnconfirmedCooldownMs`); the
// device badge says "HEOS is rebooting" meanwhile instead of an error
// (./transport.js), until the player id is matched again or
// `timing.heosRebootMaxMs` passed. The "in progress" record exists only
// once the command really left.
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import { buildRebootCommand } from '../heos/protocol.js';
import { HEOS_MATCH, HeosCommandError } from './heos-session.js';
import { getHeos, getSession, registerResetHook, sessionIds, timing } from './registry.js';
import { reportHealth } from './transport.js';

const logger = createLogger({ name: 'avr' });

// host -> { startedAt, inProgress, sawDisconnect, cooldownMs, timer }: the
// last reboot sent to one receiver. `startedAt` is on the monotonic clock
// below (never the wall clock: a clock change must not allow or refuse a
// reboot).
const reboots = new Map();
// host -> true while a reboot is being prepared (the setting read): two
// triggers at once (a scene and the dashboard) send one command, not two.
const claims = new Set();

// Monotonic clock, replaced by the tests.
let now = () => performance.now();

registerResetHook(() => {
  for (const record of reboots.values()) {
    clearTimeout(record.timer);
  }
  reboots.clear();
  claims.clear();
  now = () => performance.now();
});

/** Replace the clock (reset by __clearConnectionsForTesting()). */
export function __setRebootClockForTesting(clock) {
  now = clock;
}

/** The receiver (host) behind one Gladys device, or null without a session. */
function hostOf(externalId) {
  return getSession(externalId)?.host ?? null;
}

/** The Gladys devices of one receiver (a discovered and a manual one may share it). */
function devicesOf(host) {
  return sessionIds().filter((id) => getSession(id)?.host === host);
}

/**
 * What is known of the last HEOS reboot of one receiver: null when none was
 * sent (since the integration started), else `{ inProgress, sinceMs }`.
 */
export function heosRebootState(externalId) {
  const record = reboots.get(hostOf(externalId));
  if (!record) {
    return null;
  }
  return { inProgress: record.inProgress, sinceMs: Math.max(0, now() - record.startedAt) };
}

/** Whether a HEOS reboot sent from here is in progress (the HEOS socket is expected to drop). */
export function isHeosRebooting(externalId) {
  return reboots.get(hostOf(externalId))?.inProgress === true;
}

/**
 * Send `heos://system/reboot` to one receiver, or throw naming why nothing
 * was sent. `readConfig()` resolves the live, normalized configuration,
 * read from Gladys right before the command goes out: a failed read refuses
 * the reboot. The command goes out at once, outside the HEOS request queue.
 * Resolves once HEOS answered (`result=success`), when the socket dropped
 * first, or when no answer came within `timing.heosRebootAnswerMs` (then
 * "sent, not confirmed": with the connection still up and matched, the
 * reboot is not held in progress and only a short pause follows); rejects
 * on `result=fail`.
 */
export async function rebootHeos(gladys, externalId, { readConfig }) {
  const host = hostOf(externalId);
  if (host === null) {
    throw new Error(`Unknown AVR "${externalId}": it is not added in Gladys or not connected`);
  }
  const refuseIfBusy = () => {
    if (claims.has(host)) {
      throw new Error(`${externalId}: a HEOS reboot is already being sent, nothing sent`);
    }
    const previous = reboots.get(host);
    if (previous?.inProgress) {
      throw new Error(`${externalId}: a HEOS reboot is already in progress, nothing sent`);
    }
    if (previous && now() - previous.startedAt < previous.cooldownMs) {
      const ago = Math.round((now() - previous.startedAt) / 1000);
      const wait = Math.ceil((previous.cooldownMs - (now() - previous.startedAt)) / 1000);
      throw new Error(
        `${externalId}: HEOS was rebooted ${ago} s ago, wait ${wait} s before another reboot; nothing sent`,
      );
    }
  };
  refuseIfBusy();
  const heos = getHeos(externalId);
  if (!heos?.client?.isConnected()) {
    throw new Error(`${externalId}: cannot reboot HEOS, the HEOS connection is down; nothing sent`);
  }

  // The claim is taken before anything asynchronous, the record only once
  // the command really left.
  claims.add(host);
  let record;
  try {
    // The setting, read again now: saved off since the scene was written
    // means nothing is sent.
    let config;
    try {
      config = await readConfig();
    } catch (err) {
      throw new Error(
        `${externalId}: the configuration could not be read (${err.message}), HEOS reboot refused; nothing sent`,
        { cause: err },
      );
    }
    if (config?.allow_heos_reboot !== true) {
      throw new Error(
        `${externalId}: "Allow rebooting HEOS" is off in the configuration, HEOS reboot refused; nothing sent`,
      );
    }
    // The socket may have dropped while the configuration was read.
    if (!heos.client.isConnected()) {
      throw new Error(
        `${externalId}: cannot reboot HEOS, the HEOS connection is down; nothing sent`,
      );
    }
    record = {
      startedAt: now(),
      inProgress: true,
      sawDisconnect: false,
      cooldownMs: timing.heosRebootCooldownMs,
      timer: null,
    };
    // Outside the request queue: sent now, the answer awaited apart
    // (`requestNow`); a plain `sendCommand` for a session without it.
    const answer =
      typeof heos.requestNow === 'function'
        ? heos.requestNow(buildRebootCommand(), { timeoutMs: timing.heosRebootAnswerMs })
        : heos.client.sendCommand(buildRebootCommand())
          ? Promise.resolve(null)
          : Promise.reject(new Error(`${externalId}: HEOS is not connected`));
    // Rejected synchronously only when nothing left the socket.
    answer.catch(() => {});
    reboots.set(host, record);
    await onSent(gladys, externalId, host, record, answer);
  } finally {
    claims.delete(host);
  }
}

/** After the command left: badge, timers, and what HEOS answers. */
async function onSent(gladys, externalId, host, record, answer) {
  for (const id of devicesOf(host)) {
    reportHealth(gladys, id, { heosRebooting: true });
  }
  logger.info(
    `${externalId}: HEOS reboot sent (heos://system/reboot): HEOS is away for about a minute and ` +
      'the music stops; power, volume and inputs keep working. Next reboot allowed in ' +
      `${Math.round(timing.heosRebootCooldownMs / 1000)} s.`,
  );
  record.timer = setTimeout(
    () =>
      endReboot(
        gladys,
        host,
        `no HEOS player matched again within ${Math.round(timing.heosRebootMaxMs / 1000)} s, the badge shows the real state`,
      ),
    timing.heosRebootMaxMs,
  );
  try {
    await answer;
    logger.info(`${externalId}: HEOS accepted the reboot`);
  } catch (err) {
    if (err.notSent) {
      // Nothing left the socket (dropped in the same tick): no reboot.
      endReboot(gladys, host, 'the command could not be sent');
      reboots.delete(host);
      throw new Error(`Failed to send HEOS command to ${externalId}`, { cause: err });
    }
    if (err instanceof HeosCommandError) {
      // HEOS said no: nothing reboots, the slot is given back.
      endReboot(gladys, host, `HEOS refused it: ${err.message}`);
      reboots.delete(host);
      throw new Error(`${externalId}: HEOS refused the reboot (${err.text || `eid ${err.eid}`})`, {
        cause: err,
      });
    }
    if (!reboots.has(host) || reboots.get(host) !== record) {
      return; // Forgotten meanwhile (device deleted).
    }
    const heos = getHeos(externalId);
    if (
      record.inProgress &&
      !record.sawDisconnect &&
      heos?.pid != null &&
      heos.client?.isConnected()
    ) {
      // Sent, never answered, and the connection is still up and matched
      // (review r1 m2: a HEOS so stuck it answers nothing is the very case):
      // not held in progress, a short pause before another try.
      record.cooldownMs = timing.heosRebootUnconfirmedCooldownMs;
      logger.warn(
        `${externalId}: HEOS reboot sent, not confirmed: no answer within ${timing.heosRebootAnswerMs} ms and the connection is still up. ` +
          `Another reboot is allowed in ${Math.round(record.cooldownMs / 1000)} s.`,
      );
      endReboot(gladys, host, 'sent, not confirmed');
      return;
    }
    // The socket dropped first (or is dropping): expected of a reboot.
    logger.info(`${externalId}: no HEOS answer to the reboot (${err.message}): HEOS is restarting`);
  }
}

/**
 * Told by the HEOS session (./session.js) of every HEOS_MATCH change: a
 * reboot in progress ends when the player id is matched again after the
 * connection was lost.
 */
export function noteHeosMatch(gladys, externalId, match) {
  const host = hostOf(externalId);
  const record = reboots.get(host);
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
      host,
      `HEOS is back after ${Math.round((now() - record.startedAt) / 1000)} s`,
    );
  }
}

function endReboot(gladys, host, why) {
  const record = reboots.get(host);
  if (!record?.inProgress) {
    return;
  }
  record.inProgress = false;
  clearTimeout(record.timer);
  record.timer = null;
  for (const id of devicesOf(host)) {
    logger.info(`${id}: HEOS reboot over (${why})`);
    reportHealth(gladys, id, { heosRebooting: false });
  }
}

/**
 * Forget the reboot of one receiver (device deleted), unless `keepCooldown`
 * (session reopened, shutdown): the reboot in progress and the pause
 * between two reboots then stay — a session reopened during the outage
 * reports the "rebooting" badge again (./session.js).
 */
export function forgetReboot(externalId, { keepCooldown = false } = {}) {
  const host = hostOf(externalId);
  const record = reboots.get(host);
  if (!record || keepCooldown) {
    return;
  }
  clearTimeout(record.timer);
  reboots.delete(host);
}
