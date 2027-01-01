// -----------------------------------------------------------------------------
// Is the music a shuffled "AVR: play from …" action started still wanted?
//
// That action ends with a jump to a random track (./play-mode.js), seconds
// after its launch: sent after a stop, it would start the music again; after
// another playback, it would take the receiver back. A watch opened at the
// launch remembers what came since:
//   - from Gladys: every HEOS command (./heos-session.js), power off, input,
//     Quick Select, tuner and announcement tells notePlaybackCommand();
//   - from the remote or the HEOS app, when the receiver says so: power off,
//     input leaving HEOS, a radio started, a play state other than "play".
// What HEOS says of its play state only counts once the queue was sent: before,
// it is about the previous music (the end of an announcement, the late report
// of a pause sent just before the action). Replacing a queue may pass through
// "stop" too: whenPlaying() gives "play" a moment to come back.
// -----------------------------------------------------------------------------

import { FEATURE, HEOS_SOURCE_CODE } from './features.js';
import { onDeviceStateChange, registerResetHook } from './registry.js';

// Pseudo state keys notified by ./heos-session.js, never cached: the play
// state as HEOS sends it, and the radio now playing ('' for anything else).
export const HEOS_PLAY_STATE_KEY = 'heos_play_state';
export const HEOS_RADIO_KEY = 'heos_radio';

/** The launch was overtaken by a newer command: nothing more is sent for it. */
export class TakeoverError extends Error {
  constructor(reason, outcome) {
    super(`${reason} since this action started, ${outcome}`);
    this.name = 'TakeoverError';
  }
}

// external_id -> the watches open.
const watches = new Map();
registerResetHook(() => watches.clear());
let launches = 0;

const HEOS_STOP = /^(player\/set_play_state\?.*state=(pause|stop)|system\/reboot)/;
const HEOS_TAKEOVER =
  /^(browse\/(add_to_queue|play_stream|play_input|play_preset)|player\/(play_queue|play_next|play_previous|clear_queue))\b/;

/** Open the watch of one launch; `end()` must be called once it is over. */
export function watchPlayback(externalId) {
  launches += 1;
  const watch = {
    order: launches,
    startedAt: performance.now(),
    // Why the music must not start (again), why it is not ours any more.
    stopped: null,
    replaced: null,
    queued: false,
    playState: null,
    changed: null,
    /** Before the queue: throws when the music was asked to stop. */
    assertNotStopped() {
      if (watch.stopped) {
        throw new TakeoverError(watch.stopped, 'the music is not started');
      }
    },
    /** After the queue: throws unless the music started is still the one wanted. */
    assertOurs() {
      const reason =
        watch.stopped ?? watch.replaced ?? (watch.isIdle() ? 'playback stopped' : null);
      if (reason) {
        throw new TakeoverError(reason, 'it is left as it is');
      }
    },
    isIdle: () => watch.playState !== null && watch.playState !== 'play',
    /** Resolve once HEOS does not say "stop" or "pause" (any more), after `ms` at most. */
    async whenPlaying(ms) {
      const endsAt = performance.now() + ms;
      while (watch.isIdle() && !watch.stopped && !watch.replaced) {
        const left = endsAt - performance.now();
        if (left <= 0) {
          return;
        }
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, left);
          watch.changed = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
    },
    /** The action is over: whatever is still running for it sends nothing more. */
    end() {
      watch.replaced ??= 'the action ended';
      unsubscribe();
      watches.get(externalId)?.delete(watch);
      watch.changed?.();
    },
  };
  const unsubscribe = onDeviceStateChange((id, key, value, previous) => {
    if (id !== externalId) {
      return;
    }
    if (key === FEATURE.POWER && value === 0 && previous === 1) {
      watch.stopped ??= 'the receiver was switched off';
    } else if (
      key === FEATURE.SOURCE &&
      previous === HEOS_SOURCE_CODE &&
      value !== HEOS_SOURCE_CODE
    ) {
      watch.replaced ??= 'the input was changed';
    } else if (key === HEOS_PLAY_STATE_KEY && watch.queued) {
      watch.playState = value;
    } else if (key === HEOS_RADIO_KEY && watch.queued && value && previous !== undefined) {
      watch.replaced ??= 'a radio was started';
    }
    watch.changed?.();
  });
  if (!watches.has(externalId)) {
    watches.set(externalId, new Set());
  }
  watches.get(externalId).add(watch);
  return watch;
}

/**
 * A command that stops the music (`kind` 'stop') or plays something else
 * ('replace') was sent to one receiver. `owner`: the watch of the launch it
 * belongs to; it overtakes the launches made before that one only.
 */
export function notePlaybackCommand(externalId, kind, reason, owner = null) {
  for (const watch of watches.get(externalId) ?? []) {
    if (owner && owner.order <= watch.order) {
      continue;
    }
    if (kind === 'stop') {
      watch.stopped ??= reason;
    } else {
      watch.replaced ??= reason;
    }
    watch.changed?.();
  }
}

/** A HEOS command was sent: note it when it stops or replaces the music. */
export function noteHeosCommand(externalId, commandPath, owner) {
  if (HEOS_STOP.test(commandPath)) {
    notePlaybackCommand(externalId, 'stop', 'playback was stopped from Gladys', owner);
  } else if (HEOS_TAKEOVER.test(commandPath)) {
    notePlaybackCommand(externalId, 'replace', 'something else was played from Gladys', owner);
  }
}

/** An input was chosen from Gladys (`code` undefined: whichever a preset recalls). */
export function noteInputCommand(externalId, code) {
  if (code !== HEOS_SOURCE_CODE) {
    notePlaybackCommand(externalId, 'replace', 'the input was changed from Gladys');
  }
}
