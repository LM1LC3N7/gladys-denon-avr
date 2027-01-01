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
// logged, never thrown. Only a pause or a standby the user asked since the
// launch (./takeover.js) keeps the music from starting.
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import {
  buildGetPlayModeCommand,
  buildGetPlayStateCommand,
  buildGetQueueCommand,
  buildPlayQueueCommand,
  buildSetPlayModeCommand,
  parsePlayMode,
} from '../heos/protocol.js';
import { HeosCommandError } from './heos-session.js';
import { registerResetHook, timing } from './registry.js';
import { TakeoverError } from './takeover.js';

const logger = createLogger({ name: 'avr' });

// A get_queue answer holds 100 items at most (CLI spec); the first track is
// picked among this many.
const QUEUE_PAGE = 100;
const MAX_QUEUE = 500;
// How many times the jump is asked for when HEOS stops right before it is sent.
const JUMP_TRIES = 3;

// external_id -> the shuffle last confirmed by HEOS. Two scenes at once take turns (`turns`), or both
// would read the mode before either writes it.
const modes = new Map();
const turns = new Map();
registerResetHook(() => {
  modes.clear();
  turns.clear();
});

function inTurn(externalId, run) {
  const turn = (turns.get(externalId) ?? Promise.resolve()).then(run);
  turns.set(
    externalId,
    turn.catch(() => {}),
  );
  return turn;
}

const ask = (heos, command, options) =>
  heos.request(command, { timeoutMs: timing.playModeTimeoutMs, ...options });

/** Set the shuffle (`on` | `off`) of one player, its repeat kept; throws when not confirmed. */
function setShuffle(externalId, heos, wanted, watch) {
  return inTurn(externalId, async () => {
    const options = { beforeSend: watch.assertOurs };
    const mode = parsePlayMode(
      (await ask(heos, buildGetPlayModeCommand(heos.pid), options)).message,
    );
    if (!mode.repeat) {
      throw new Error('HEOS gave no repeat mode, nothing written so as not to lose it');
    }
    if (mode.shuffle !== wanted) {
      const command = buildSetPlayModeCommand(heos.pid, {
        repeat: mode.repeat,
        shuffle: wanted,
      });
      try {
        await ask(heos, command, options);
      } catch (err) {
        // Refused, the mode stays; without an answer, nobody knows.
        if (!(err instanceof HeosCommandError)) {
          modes.delete(externalId);
        }
        throw err;
      }
    }
    modes.set(externalId, wanted);
  });
}

/** The queue, page by page; a page missing after the first is done without. */
async function readQueue(heos) {
  const queue = [];
  const endsAt = performance.now() + timing.playModeTimeoutMs;
  for (let left = timing.playModeTimeoutMs; left > 0; left = endsAt - performance.now()) {
    const start = queue.length;
    let page;
    try {
      const command = buildGetQueueCommand(heos.pid, [start, start + QUEUE_PAGE - 1]);
      const answer = await ask(heos, command, { timeoutMs: left });
      page = Array.isArray(answer.payload) ? answer.payload : [];
    } catch (err) {
      if (start === 0) {
        throw err;
      }
      break;
    }
    queue.push(...page);
    if (page.length !== QUEUE_PAGE || queue.length >= MAX_QUEUE) {
      break;
    }
  }
  return queue;
}

/** Wait for HEOS to play; it may play without saying so: asked again while it says "stop". */
async function untilPlaying(heos, watch) {
  const poll = setInterval(() => {
    if (watch.isIdle()) {
      heos.client.sendCommand(buildGetPlayStateCommand(heos.pid));
    }
  }, timing.shufflePollMs);
  poll.unref();
  try {
    await watch.whenPlaying(timing.shufflePlayWaitMs);
  } finally {
    clearInterval(poll);
  }
}

/** Play one track of the queue, as soon as HEOS plays; throws when it does not, or is overtaken. */
async function jumpTo(heos, watch, qid) {
  for (let tries = 1; ; tries += 1) {
    await untilPlaying(heos, watch);
    let idle = false;
    try {
      await ask(heos, buildPlayQueueCommand(heos.pid, qid), {
        owner: watch,
        beforeSend: () => {
          watch.assertOurs();
          idle = watch.isIdle();
          if (idle) {
            throw new Error('not playing');
          }
        },
      });
      return;
    } catch (err) {
      // Stopped while the request waited for its turn: "play" may follow.
      if (!idle || tries >= JUMP_TRIES) {
        throw err;
      }
    }
  }
}

/** Jump to a random track of the queue that has just started, if it is still wanted. */
async function startAtRandomTrack(externalId, heos, watch) {
  try {
    // HEOS still changing queues: read once it plays the new one.
    await untilPlaying(heos, watch);
    const queue = await readQueue(heos);
    const index = Math.floor(Math.random() * queue.length);
    const qid = queue[index]?.qid;
    // Index 0 is where the queue starts: no jump.
    if (index > 0 && qid !== undefined && qid !== null) {
      await jumpTo(heos, watch, qid);
    }
  } catch (err) {
    if (err instanceof TakeoverError) {
      logger.info(`${externalId}: no random first track: ${err.message}`);
      return;
    }
    logger.warn(
      `${externalId}: no random first track, the music goes on as HEOS started it: ${err.message}`,
    );
  }
}

const warnNotSet = (externalId, wanted, reason) =>
  logger.warn(
    `${externalId}: shuffle "${wanted}" could not be confirmed, the music starts anyway: ${reason}`,
  );

/** Once the queue plays: the setting again when it failed, then the random first track. */
async function afterQueue(externalId, heos, wanted, watch, outcome) {
  if (outcome.error) {
    // A receiver waking up refuses it, then takes it: one more try.
    try {
      await setShuffle(externalId, heos, wanted, watch);
      outcome.error = null;
    } catch (err) {
      if (err instanceof TakeoverError) {
        logger.info(
          `${externalId}: shuffle "${wanted}" not set (${outcome.error.message}): ${err.message}`,
        );
      } else {
        warnNotSet(externalId, wanted, `${outcome.error.message}; tried again: ${err.message}`);
      }
      return;
    }
  }
  if (wanted === 'on') {
    await startAtRandomTrack(externalId, heos, watch);
  }
  // Another scene may be changing it right now.
  await inTurn(externalId, () => {});
}

/**
 * Queue a list of tracks by `play(requestOptions)` with the shuffle `wanted`
 * (`on` | `off`) set first. `watch`: the watch of this launch (./takeover.js).
 * Resolves the shuffle in place at the end, or `failed` when it could not be
 * confirmed; throws when the music did not start.
 */
export async function playShuffled(externalId, heos, wanted, watch, play) {
  const outcome = { error: null };
  try {
    await setShuffle(externalId, heos, wanted, watch);
  } catch (err) {
    outcome.error = err;
  }
  await play({
    owner: watch,
    beforeSend: () => {
      watch.assertNotStopped();
      watch.queued = true;
    },
  });
  const pause = watch.stopped?.command;
  if (pause) {
    // Paused while HEOS was loading the list: the music may have started
    // after it. Once more, now that HEOS has answered.
    logger.info(`${externalId}: paused while the music was loading, the pause is sent again`);
    heos.client.sendCommand(pause, watch);
  }
  // The music plays: the rest never holds the action past its time.
  const left = timing.shuffleActionMs - (performance.now() - watch.startedAt);
  if (left > 0) {
    let timer;
    await Promise.race([
      afterQueue(externalId, heos, wanted, watch, outcome),
      new Promise((resolve) => {
        timer = setTimeout(resolve, left);
      }),
    ]);
    clearTimeout(timer);
  } else if (outcome.error) {
    warnNotSet(externalId, wanted, outcome.error.message);
  }
  return outcome.error ? 'failed' : (modes.get(externalId) ?? 'failed');
}
