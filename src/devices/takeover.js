// -----------------------------------------------------------------------------
// Is the music a shuffled "AVR: play from …" action starts still wanted?
//
// That action ends with a jump to a random track (./play-mode.js), seconds
// after its launch: sent after a stop, it would start the music again. A
// watch opened at the launch remembers what came since. Two rules, either
// side of the moment the queue is sent:
//   - before: the playlist replaces whatever there was, so only the user
//     asking Gladys for a pause or the standby cancels the action, unless
//     a newer playback or power on was asked since. Not in the first
//     `timing.sameBlockMs`: the actions of one scene block start together;
//   - after: the jump is dropped for any newer command from Gladys (pause,
//     standby, input, playback, announcement), and when the receiver reports
//     its standby or an input other than HEOS. A play state other than
//     "play" decides nothing by itself (HEOS may "stop" between two queues):
//     whenPlaying() gives "play" a bounded time to come.
// -----------------------------------------------------------------------------

import { FEATURE, HEOS_SOURCE_CODE } from './features.js';
import { onDeviceStateChange, registerResetHook, timing } from './registry.js';

// Pseudo state key notified by ./heos-session.js, never cached: the play
// state as HEOS sends it.
export const HEOS_PLAY_STATE_KEY = 'heos_play_state';

/** The launch was overtaken by a newer command: nothing more is sent for it. */
export class TakeoverError extends Error {
  constructor(reason, outcome = 'it is left as it is') {
    super(`${reason} since this action started, ${outcome}`);
    this.name = 'TakeoverError';
  }
}

// The watches open, all receivers.
const watches = new Set();
registerResetHook(() => watches.clear());
let launches = 0;

const HEOS_PAUSE = /^player\/set_play_state\?.*state=(pause|stop)/;
const HEOS_PLAY = /^player\/set_play_state\?.*state=play/;
// Not clear_queue: only an announcement sends it, mostly once it is over.
const HEOS_PLAYBACK =
  /^(browse\/(add_to_queue|play_stream|play_input|play_preset)|player\/(play_queue|play_next|play_previous))\b/;

/** Open the watch of one launch; `end()` must be called once it is over. */
export function watchPlayback(externalId) {
  launches += 1;
  const watch = {
    externalId,
    order: launches,
    startedAt: performance.now(),
    // The last pause or standby asked from Gladys, `{ reason, command }`
    // (`command`: the HEOS one, for a pause), until a newer playback.
    stopped: null,
    // Why the music is not ours any more (only once the queue was sent).
    replaced: null,
    queued: false,
    playState: null,
    changed: null,
    /** Before the queue: throws when the user asked for a stop. */
    assertNotStopped() {
      if (watch.stopped) {
        throw new TakeoverError(watch.stopped.reason, 'the music is not started');
      }
    },
    /** After the queue: throws when something newer came. */
    assertOurs() {
      const reason = watch.stopped?.reason ?? watch.replaced;
      if (reason) {
        throw new TakeoverError(reason);
      }
    },
    isIdle: () => watch.playState !== null && watch.playState !== 'play',
    /** Resolve once HEOS does not say "stop" or "pause" (any more); throws after `ms`, or overtaken. */
    async whenPlaying(ms) {
      // Ended by the timer, not by reading a clock: every turn of the loop
      // waits for a real event, whatever `ms`.
      let late = false;
      const timer = setTimeout(() => {
        late = true;
        watch.changed?.();
      }, ms);
      try {
        for (;;) {
          watch.assertOurs();
          if (!watch.isIdle()) {
            return;
          }
          if (late) {
            throw new TakeoverError('playback stopped');
          }
          await new Promise((resolve) => {
            watch.changed = resolve;
          });
        }
      } finally {
        clearTimeout(timer);
      }
    },
    /** The action is over: whatever is still running for it sends nothing more. */
    end() {
      watch.replaced ??= 'the action ended';
      unsubscribe();
      watches.delete(watch);
      watch.changed?.();
    },
  };
  const unsubscribe = onDeviceStateChange((id, key, value, previous) => {
    if (id !== externalId || !watch.queued) {
      return;
    }
    if (key === FEATURE.POWER && value === 0 && previous === 1) {
      watch.replaced ??= 'the receiver was switched off';
    } else if (
      key === FEATURE.SOURCE &&
      previous === HEOS_SOURCE_CODE &&
      value !== HEOS_SOURCE_CODE
    ) {
      watch.replaced ??= 'the input was changed';
    } else if (key === HEOS_PLAY_STATE_KEY) {
      watch.playState = value;
    }
    watch.changed?.();
  });
  watches.add(watch);
  return watch;
}

/** Watches still open (tests: none once the action is over). */
export function openWatches() {
  return watches.size;
}

/**
 * Tell every older launch of one receiver about a command sent to it. `owner`:
 * the watch of the launch it belongs to, overtaking the ones made before only.
 */
function tell(externalId, owner, update) {
  for (const watch of watches) {
    if (watch.externalId === externalId && !(owner && owner.order <= watch.order)) {
      update(watch);
      watch.changed?.();
    }
  }
}

/** The user asked Gladys for a pause (`command`: as sent to HEOS) or the standby. */
function noteStop(externalId, reason, command, owner) {
  tell(externalId, owner, (watch) => {
    if (watch.queued || performance.now() - watch.startedAt >= timing.sameBlockMs) {
      watch.stopped = { reason, command };
    }
  });
}

/** Music wanted (again) from Gladys: `reason` when it is not the music of the watch. */
export function notePlayback(externalId, reason = null, owner = null) {
  tell(externalId, owner, (watch) => {
    watch.stopped = null;
    if (watch.queued) {
      watch.replaced ??= reason;
    }
  });
}

/** A HEOS command was sent: note it when it stops, resumes or replaces the music. */
export function noteHeosCommand(externalId, commandPath, owner) {
  if (HEOS_PAUSE.test(commandPath)) {
    noteStop(externalId, 'playback was paused from Gladys', commandPath, owner);
  } else if (HEOS_PLAY.test(commandPath)) {
    notePlayback(externalId);
  } else if (HEOS_PLAYBACK.test(commandPath)) {
    notePlayback(externalId, 'something else was played from Gladys', owner);
  }
}

/** A power command was sent; the standby after an announcement (`byModule`) is not the user's. */
export function notePowerCommand(externalId, on, byModule) {
  if (on) {
    notePlayback(externalId);
  } else if (!byModule) {
    noteStop(externalId, 'the receiver was switched off from Gladys');
  }
}

/** An input was chosen from Gladys (`code` undefined: whichever a preset recalls). */
export function noteInputCommand(externalId, code) {
  tell(externalId, null, (watch) => {
    if (watch.queued && code !== HEOS_SOURCE_CODE) {
      watch.replaced ??= 'the input was changed from Gladys';
    }
  });
}
