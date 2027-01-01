// -----------------------------------------------------------------------------
// Shuffle for the "AVR: play from …" scene actions (./qobuz.js), through the
// HEOS play mode (CLI spec 4.2.13 and 4.2.14).
//
// The play mode is a setting of the player, kept after the playlist, and
// set_play_mode always writes the repeat and the shuffle together: the
// current mode is read first, and nothing is written when its repeat is
// unknown. The spec does not say which track a queue replaced with shuffle on
// starts with, so a random one of the queue is asked for once it plays.
//
// Every step is a bonus on top of the music: short timeouts, and a failure is
// logged, never thrown.
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import {
  buildGetPlayModeCommand,
  buildGetQueueCommand,
  buildPlayQueueCommand,
  buildSetPlayModeCommand,
  parsePlayMode,
} from '../heos/protocol.js';
import { timing } from './registry.js';

const logger = createLogger({ name: 'avr' });

// The queue items the first track is picked from: one page of get_queue.
const FIRST_TRACK_RANGE = [0, 99];

const ask = (heos, command) => heos.request(command, { timeoutMs: timing.playModeTimeoutMs });

/**
 * Set the shuffle (`on` | `off`) of one player, its repeat kept. Resolves the
 * shuffle now in place, or `failed` (logged) when it could not be set.
 */
export async function applyShuffle(externalId, heos, wanted) {
  try {
    const mode = parsePlayMode((await ask(heos, buildGetPlayModeCommand(heos.pid))).message);
    if (!mode.repeat) {
      throw new Error('HEOS gave no repeat mode, nothing written so as not to lose it');
    }
    if (mode.shuffle !== wanted) {
      await ask(heos, buildSetPlayModeCommand(heos.pid, { repeat: mode.repeat, shuffle: wanted }));
    }
    return wanted;
  } catch (err) {
    logger.warn(
      `${externalId}: shuffle "${wanted}" could not be confirmed, the music starts anyway: ${err.message}`,
    );
    return 'failed';
  }
}

/** Jump to a random track of the queue that has just started. */
export async function startAtRandomTrack(externalId, heos) {
  try {
    const { payload } = await ask(heos, buildGetQueueCommand(heos.pid, FIRST_TRACK_RANGE));
    const queue = Array.isArray(payload) ? payload : [];
    const index = Math.floor(Math.random() * queue.length);
    const qid = queue[index]?.qid;
    // Index 0 is where the queue starts: no jump.
    if (index > 0 && qid !== undefined && qid !== null) {
      await ask(heos, buildPlayQueueCommand(heos.pid, qid));
    }
  } catch (err) {
    logger.warn(
      `${externalId}: no random first track, the music goes on as HEOS started it: ${err.message}`,
    );
  }
}
