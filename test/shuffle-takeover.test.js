// A shuffled "AVR: play from …" overtaken by something newer, two of them at
// once, and the setting tried again (src/devices/takeover.js, play-mode.js),
// against a fake HEOS CLI: never a music started again after a stop.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSceneActionHandlers } from '../src/scenes/actions.js';
import { runFeatureCommand, runSelectSourceAction } from '../src/devices/avr.js';
import {
  playHeosFavorite,
  selectQuickSelect,
  selectTuner,
  sendTunerCommand,
  setPower,
  setSource,
} from '../src/devices/control.js';
import {
  __clearConnectionsForTesting,
  __setConnectionForTesting,
  __setLastKnownStateForTesting,
  __setTimingForTesting,
  getHeos,
  updateState,
} from '../src/devices/registry.js';
import {
  cancelAnnouncement,
  finishAnnouncement,
  playAnnouncement,
} from '../src/devices/announcements.js';
import { noteHeosCommand, openWatches, watchPlayback } from '../src/devices/takeover.js';
import { normalizeConfig } from '../src/config.js';
import { createFakeTelnetClient } from '../test-fixtures/fakeClients.js';
import { FAKE_PID as PID, connectFakeHeos } from '../test-fixtures/fakeHeos.js';
import { qobuzReceiver } from '../test-fixtures/qobuzReceiver.js';

const ID = 'avr:takeover';
const config = normalizeConfig();
const handlers = createSceneActionHandlers(() => config);
const tracks = (from, to) =>
  Array.from({ length: to - from + 1 }, (_, i) => ({ song: `T${from + i}`, qid: from + i }));
const QUEUE = tracks(1, 4);

test.afterEach(() => {
  __clearConnectionsForTesting();
});

const modeIs = (shuffle) => [{ message: `pid=${PID}&repeat=off&shuffle=${shuffle}` }];

/**
 * A receiver on, on HEOS, whose play mode is `receiver.mode`; `during[command]`
 * runs (once) when that command arrives, before its answer.
 */
async function connect(t, { overrides = {}, during = {}, shuffle = 'off' } = {}) {
  const receiver = { shuffle, telnet: createFakeTelnetClient() };
  const respond = qobuzReceiver({
    overrides: {
      'player/get_play_mode': () => modeIs(receiver.shuffle),
      'player/set_play_mode': (params) => {
        receiver.shuffle = params.shuffle;
        return [{}];
      },
      'player/get_queue': () => [{ payload: QUEUE }],
      ...overrides,
    },
  });
  receiver.fake = await connectFakeHeos(t, ID, (command, params) => {
    const act = during[command];
    delete during[command];
    act?.(receiver);
    return respond(command, params);
  });
  receiver.during = during;
  __setConnectionForTesting(ID, receiver.telnet);
  __setLastKnownStateForTesting(ID, { power: 1, source: 'NET', playback_state: 1 });
  // `sameBlockMs` 0: what a test does during the search is a later command.
  __setTimingForTesting({
    zoneSwitchDelayMs: 0,
    playModeTimeoutMs: 150,
    shufflePlayWaitMs: 150,
    sameBlockMs: 0,
  });
  t.mock.method(Math, 'random', () => 0.99);
  receiver.lines = [];
  for (const method of ['log', 'warn', 'error']) {
    t.mock.method(console, method, (...args) => receiver.lines.push(args.join(' ')));
  }
  return receiver;
}

const play = (fields = {}) =>
  handlers.play_qobuz({ avr: ID, name: 'Jazz du matin', shuffle: 'on', ...fields });
const press = (key, value = 1) => runFeatureCommand({}, ID, key, value, config);
const has = ({ fake }, command) => fake.received.some((line) => line.includes(command));
const count = ({ fake }, command) => fake.received.filter((line) => line.includes(command)).length;

const FROM_GLADYS = {
  pause: () => press('pause'),
  'next track': () => press('next'),
  'power off (device)': () => press('power', 0),
  'power off (scene)': () => setPower(ID, false, 'main'),
  'input (device)': () => press('source', 'SAT/CBL'),
  'input (device, by number)': () => press('source_index', 0),
  'input (scene)': () => setSource(ID, 'SAT/CBL', 'main'),
  'input (action)': () =>
    runSelectSourceAction({}, { fields: { device: ID, source: 'SAT/CBL' }, config }),
  'Quick Select': () => selectQuickSelect(ID, 1, 'main'),
  tuner: () => selectTuner(ID, 'main'),
  'tuner preset': () => sendTunerCommand(ID, 'preset_up', 'main'),
  'HEOS favorite': () => playHeosFavorite(ID, 1, 'main'),
  announcement: () => playAnnouncement(ID, 'http://gladys.test/tts.mp3', config),
};
for (const [name, act] of Object.entries(FROM_GLADYS)) {
  test(`${name} from Gladys once the queue is sent: no jump to a random track`, async (t) => {
    t.after(() => cancelAnnouncement(ID));
    let acted;
    const receiver = await connect(t, {
      during: {
        'player/get_queue': () => {
          acted = act();
        },
      },
    });
    const result = await play();
    await acted;
    assert.ok(has(receiver, 'add_to_queue'));
    assert.equal(has(receiver, 'play_queue'), false);
    assert.equal(result.shuffle, 'on');
    assert.match(receiver.lines.join('\n'), /no random first track: .* since this action started/);
  });
}

test('the announcement counts from the moment it is asked, before its stream is sent', async (t) => {
  t.after(() => cancelAnnouncement(ID));
  const receiver = await connect(t, {
    during: {
      'player/get_queue': () => {
        updateState(ID, { power: undefined });
        __setTimingForTesting({ wakeConfirmMs: 60_000, announcementAckMs: 1 });
        playAnnouncement(ID, 'http://gladys.test/tts.mp3', config);
      },
    },
  });
  await play();
  assert.equal(has(receiver, 'play_stream'), false);
  assert.equal(has(receiver, 'play_queue'), false);
});

const NOT_A_TAKEOVER = {
  'the volume': () => press('volume', 20),
  'the network input': () => setSource(ID, 'NET', 'main'),
  'power on': () => setPower(ID, true, 'main'),
  'play pressed': () => press('play'),
};
for (const [name, act] of Object.entries(NOT_A_TAKEOVER)) {
  test(`${name} does not prevent the random first track`, async (t) => {
    const receiver = await connect(t, { during: { 'player/get_queue': act } });
    await play();
    assert.ok(has(receiver, `play_queue?pid=${PID}&qid=4`));
  });
}

const state = (value) => (receiver) =>
  receiver.fake.push('event/player_state_changed', `&state=${value}`);
const FROM_THE_RECEIVER = {
  'a pause': [state('pause')],
  'a stop': [state('play'), state('stop')],
  'the power off': [() => updateState(ID, { power: 0 })],
  'another input': [() => updateState(ID, { source: 'SAT/CBL' })],
};
for (const [name, signals] of Object.entries(FROM_THE_RECEIVER)) {
  test(`${name} reported by the receiver (remote, HEOS app): no jump`, async (t) => {
    const receiver = await connect(t, {
      during: {
        'player/get_queue': (target) => signals.forEach((signal) => signal(target)),
      },
    });
    const result = await play();
    assert.ok(has(receiver, 'add_to_queue'));
    assert.equal(has(receiver, 'play_queue'), false);
    assert.equal(result.shuffle, 'on');
  });
}

/** What ./announcements.js sends once its announcement is over. */
const finishedAnnouncement = () => getHeos(ID).client.sendCommand(`player/clear_queue?pid=${PID}`);
const NOTHING_NEW = {
  'another receiver switched off': [
    () => {
      updateState('avr:other', { power: 1 });
      updateState('avr:other', { power: 0 });
    },
  ],
  'the queue emptied after an announcement': [() => finishedAnnouncement()],
  'the switch to HEOS reported late': [() => updateState(ID, { source: 'NET' })],
  'the stop of the replaced queue, then play': [
    state('stop'),
    (receiver) => setTimeout(() => state('play')(receiver), 50),
  ],
};
for (const [name, signals] of Object.entries(NOTHING_NEW)) {
  test(`${name}: the jump is still sent`, async (t) => {
    const receiver = await connect(t, {
      during: {
        'player/get_queue': (target) => signals.forEach((signal) => signal(target)),
      },
    });
    if (name.startsWith('the switch')) {
      updateState(ID, { source: 'SAT/CBL' });
    }
    await play();
    assert.ok(has(receiver, `play_queue?pid=${PID}&qid=4`));
  });
}

test('the jump follows "play" at once, without waiting its whole time', async (t) => {
  const receiver = await connect(t, {
    during: {
      'player/get_queue': (target) => {
        state('stop')(target);
        setTimeout(() => state('play')(target), 50);
      },
    },
  });
  __setTimingForTesting({ shufflePlayWaitMs: 10_000 });
  const startedAt = performance.now();
  await play();
  assert.ok(performance.now() - startedAt < 5_000);
  assert.ok(has(receiver, `play_queue?pid=${PID}&qid=4`));
});

test('the stop of the previous music, before the queue is sent, changes nothing', async (t) => {
  const receiver = await connect(t, { during: { 'player/get_play_mode': state('stop') } });
  await play();
  assert.ok(has(receiver, `play_queue?pid=${PID}&qid=4`));
});

test('a pause while the playlist loads: the queue is not even read', async (t) => {
  const receiver = await connect(t, { during: { 'browse/add_to_queue': () => press('pause') } });
  await play();
  assert.equal(has(receiver, 'get_queue'), false);
  assert.equal(has(receiver, 'play_queue'), false);
});

test('a stop seen while the jump waits behind another request: not sent', async (t) => {
  const receiver = await connect(t, {
    overrides: { 'player/get_volume': () => [{ delayMs: 60 }] },
    during: {
      'player/get_queue': (target) => {
        // Queued before the jump; the stop comes while it is awaited.
        getHeos(ID).request(`player/get_volume?pid=${PID}`);
        target.during['player/get_volume'] = () => setTimeout(() => press('pause'), 20);
      },
    },
  });
  await play();
  assert.ok(has(receiver, 'state=pause'));
  assert.equal(has(receiver, 'play_queue'), false);
});

const USER_STOPS = {
  'a pause': () => press('pause'),
  'a power off (device)': () => {
    press('power', 0);
    updateState(ID, { power: 0 });
  },
  'a power off (scene)': () => {
    setPower(ID, false, 'main');
    updateState(ID, { power: 0 });
  },
};
for (const [name, act] of Object.entries(USER_STOPS)) {
  for (const command of ['browse/browse', 'player/get_play_mode']) {
    for (const shuffle of ['on', 'off']) {
      test(`${name} from Gladys during ${command}, Shuffle "${shuffle}": the music is never started`, async (t) => {
        const receiver = await connect(t, { during: { [command]: act } });
        await assert.rejects(
          play({ shuffle }),
          /since this action started, the music is not started/,
        );
        assert.equal(has(receiver, 'add_to_queue'), false);
        assert.equal(has(receiver, 'play_queue'), false);
        assert.ok(!receiver.telnet.sent.some((line) => /^(ZMON|PWON|SI)/.test(line)));
        assert.equal(has(receiver, 'play_mode'), command !== 'browse/browse');
      });
    }
  }

  test(`${name} in the same scene block: the playlist starts as without shuffle`, async (t) => {
    const receiver = await connect(t, { during: { 'browse/browse': act } });
    __setTimingForTesting({ sameBlockMs: 1_000 });
    await play();
    assert.ok(has(receiver, 'add_to_queue'));
    assert.ok(has(receiver, `play_queue?pid=${PID}&qid=4`));
    assert.equal(count(receiver, 'state=pause'), name === 'a pause' ? 1 : 0);
  });

  test(`${name}, then music or power asked again before the queue: the playlist starts`, async (t) => {
    for (const again of [
      () => press('play'),
      () => playHeosFavorite(ID, 1, 'main'),
      () => press('power', 1),
      () => setPower(ID, true, 'main'),
    ]) {
      const receiver = await connect(t, {
        during: {
          'browse/browse': () => {
            act();
            again();
          },
        },
      });
      await play();
      assert.ok(has(receiver, `play_queue?pid=${PID}&qid=4`));
      __clearConnectionsForTesting();
      t.mock.restoreAll();
    }
  });
}

test('a pause one second after the launch is not its scene block any more', async (t) => {
  const receiver = await connect(t, {
    overrides: { 'player/get_play_mode': () => [{ ...modeIs('off')[0], delayMs: 1_100 }] },
    during: { 'player/get_play_mode': () => setTimeout(() => press('pause'), 1_050) },
  });
  __setTimingForTesting({ sameBlockMs: 1_000, playModeTimeoutMs: 5_000 });
  await assert.rejects(play(), /paused from Gladys since this action started/);
  assert.equal(has(receiver, 'add_to_queue'), false);
});

const BEFORE_THE_QUEUE = {
  'another input chosen from Gladys': () => setSource(ID, 'SAT/CBL', 'main'),
  'another input reported': () => updateState(ID, { source: 'SAT/CBL' }),
  'the standby reported': () => updateState(ID, { power: 0 }),
  'another playback': () => playHeosFavorite(ID, 1, 'main'),
  'the queue emptied after an announcement': () => finishedAnnouncement(),
  'a stop of HEOS': (receiver) => receiver.fake.push('event/player_state_changed', '&state=stop'),
};
for (const [name, act] of Object.entries(BEFORE_THE_QUEUE)) {
  for (const command of ['browse/browse', 'player/get_play_mode']) {
    test(`${name} during ${command}: the playlist replaces it all, random first track included`, async (t) => {
      const receiver = await connect(t, { during: { [command]: act } });
      const result = await play();
      assert.equal(result.shuffle, 'on');
      assert.ok(has(receiver, 'add_to_queue'));
      assert.ok(has(receiver, `play_queue?pid=${PID}&qid=4`));
    });
  }
}

test('an announcement over during the search, its receiver sent back to standby: switched on again, the playlist starts', async (t) => {
  t.after(() => cancelAnnouncement(ID));
  const receiver = await connect(t, {
    during: {
      'browse/browse': () => {
        finishAnnouncement(ID, 'over');
        assert.ok(receiver.telnet.sent.includes('ZMOFF'));
        updateState(ID, { power: 0 });
        receiver.telnet.sent.length = 0;
      },
    },
  });
  updateState(ID, { power: 0 });
  __setTimingForTesting({ wakeConfirmMs: 1 });
  await playAnnouncement(ID, 'http://gladys.test/tts.mp3', {
    ...config,
    announcement_volume: 0,
    wake_delay_seconds: 0,
  });
  updateState(ID, { power: 1, playback_state: 0 });
  await play();
  assert.ok(receiver.telnet.sent.includes('ZMON'));
  assert.ok(has(receiver, `play_queue?pid=${PID}&qid=4`));
});

test('"Do not change" and an ignored shuffle still play after a pause, as before', async (t) => {
  for (const fields of [{ shuffle: 'keep' }, { mode: 'append' }]) {
    const receiver = await connect(t, {
      during: { 'browse/get_music_sources': () => press('pause') },
    });
    await play(fields);
    assert.ok(has(receiver, 'state=pause'));
    assert.ok(has(receiver, 'add_to_queue'));
    __clearConnectionsForTesting();
    t.mock.restoreAll();
  }
});

test('two opposite scenes at once: each one says the shuffle really in place', async (t) => {
  for (const order of [
    ['on', 'off'],
    ['off', 'on'],
  ]) {
    for (const before of ['on', 'off']) {
      const receiver = await connect(t, { shuffle: before });
      const results = await Promise.all(order.map((shuffle) => play({ shuffle })));
      assert.equal(receiver.shuffle, order[1]);
      assert.deepEqual(
        results.map((result) => result.shuffle),
        [order[1], order[1]],
      );
      __clearConnectionsForTesting();
      t.mock.restoreAll();
    }
  }
});

test('the other scene is refused the setting, or gets no answer: the first one stays truthful', async (t) => {
  for (const [reply, expected] of [
    [[{ result: 'fail', message: `eid=13&text=Busy&pid=${PID}` }], 'on'],
    [[], 'failed'],
  ]) {
    let mode = 'off';
    await connect(t, {
      overrides: {
        'player/get_play_mode': () => modeIs(mode),
        'player/set_play_mode': (params) => {
          if (params.shuffle === 'off') {
            return reply;
          }
          mode = 'on';
          return [{}];
        },
      },
    });
    const results = await Promise.all([play({ shuffle: 'on' }), play({ shuffle: 'off' })]);
    assert.deepEqual(
      results.map((result) => result.shuffle),
      [expected, 'failed'],
    );
    __clearConnectionsForTesting();
    t.mock.restoreAll();
  }
});

test('two shuffled scenes at once: the last one keeps its random first track', async (t) => {
  const receiver = await connect(t);
  await Promise.all([play(), play()]);
  assert.equal(count(receiver, 'add_to_queue'), 2);
  assert.match(receiver.fake.received.filter((line) => /_queue/.test(line)).at(-1), /play_queue/);
});

test('a launch overtakes the ones made before it only', () => {
  const first = watchPlayback(ID);
  const second = watchPlayback(ID);
  const other = watchPlayback('avr:other');
  const open = [first, second, other];
  for (const watch of open) {
    watch.queued = true;
  }
  noteHeosCommand(ID, 'browse/add_to_queue?pid=1&aid=4', first);
  assert.deepEqual([first.replaced, second.replaced], [null, null]);
  noteHeosCommand(ID, 'browse/add_to_queue?pid=1&aid=4', second);
  assert.match(first.replaced, /something else was played/);
  assert.equal(second.replaced, null);
  noteHeosCommand(ID, 'player/play_next?pid=1');
  assert.match(second.replaced, /something else was played/);
  assert.equal(other.replaced, null);
  for (const watch of open) {
    watch.end();
  }
});

test('a pause that HEOS never got is not counted', async (t) => {
  const receiver = await connect(t);
  const watch = watchPlayback(ID);
  receiver.fake.close();
  while (getHeos(ID).client.isConnected()) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(
    getHeos(ID).client.sendCommand(`player/set_play_state?pid=${PID}&state=pause`),
    false,
  );
  assert.equal(watch.stopped, null);
  watch.end();
});

test('nothing is left watching once the action is over, played or failed', async (t) => {
  await connect(t);
  await play();
  await assert.rejects(play({ name: 'Nowhere to be found' }), /No Qobuz playlist/);
  assert.equal(openWatches(), 0);
});

test('the setting refused by a receiver waking up is set after the queue, once, then the random track', async (t) => {
  let refused = 0;
  const receiver = await connect(t, {
    overrides: {
      'player/get_play_mode': () =>
        refused++ === 0
          ? [{ result: 'fail', message: `eid=13&text=Processing previous command&pid=${PID}` }]
          : modeIs('off'),
    },
  });
  const result = await play();
  const steps = receiver.fake.received
    .filter((line) => /play_mode|_queue/.test(line))
    .map((line) => /\/(\w+)\?/.exec(line)[1]);
  assert.deepEqual(steps, [
    'get_play_mode',
    'add_to_queue',
    'get_play_mode',
    'set_play_mode',
    'get_queue',
    'play_queue',
  ]);
  assert.equal(result.shuffle, 'on');
  assert.doesNotMatch(receiver.lines.join('\n'), /could not be confirmed/);
});

test('the setting is not tried again for a music stopped or replaced since', async (t) => {
  const receiver = await connect(t, {
    overrides: { 'player/get_play_mode': () => [{ message: `pid=${PID}` }] },
    during: { 'browse/add_to_queue': () => press('pause') },
  });
  const result = await play();
  assert.equal(result.shuffle, 'failed');
  assert.equal(count(receiver, 'get_play_mode'), 1);
  assert.match(receiver.lines.join('\n'), /shuffle "on" not set/);
  assert.doesNotMatch(receiver.lines.join('\n'), /the music starts anyway/);
});

test('the setting is not tried again over the one of a newer scene', async (t) => {
  let reads = 0;
  const receiver = await connect(t, {
    overrides: {
      'player/get_play_mode': () => (reads++ === 0 ? [{ message: `pid=${PID}` }] : modeIs('off')),
      // The first playlist is queued after the second scene set its shuffle.
      'browse/add_to_queue': () => [{ delayMs: 20 }],
    },
  });
  const results = await Promise.all([play({ shuffle: 'on' }), play({ shuffle: 'off' })]);
  assert.equal(receiver.shuffle, 'off');
  assert.deepEqual(
    results.map((result) => result.shuffle),
    ['failed', 'off'],
  );
  assert.equal(has(receiver, 'shuffle=on'), false);
});

test('HEOS lost before the queue: the action fails, no log says the music starts', async (t) => {
  const receiver = await connect(t, {
    during: { 'player/get_play_mode': ({ fake }) => fake.close() },
  });
  await assert.rejects(play(), /HEOS/);
  assert.doesNotMatch(receiver.lines.join('\n'), /the music starts anyway/);
});

test('past the time of a scene action, nothing more is tried and it is answered', async (t) => {
  const receiver = await connect(t, {
    overrides: { 'player/get_play_mode': () => [{ message: `pid=${PID}` }] },
  });
  __setTimingForTesting({ shuffleActionMs: 0 });
  const late = await play();
  assert.equal(late.shuffle, 'failed');
  assert.equal(count(receiver, 'get_play_mode'), 1);
  assert.match(receiver.lines.join('\n'), /could not be confirmed, the music starts anyway/);
});

test('the time of a scene action ends while HEOS is silent: answered then, no late jump', async (t) => {
  const receiver = await connect(t, {
    overrides: { 'player/get_queue': () => [{ payload: QUEUE, delayMs: 400 }] },
  });
  __setTimingForTesting({ playModeTimeoutMs: 5_000, shuffleActionMs: 200 });
  const startedAt = performance.now();
  const result = await play();
  assert.ok(performance.now() - startedAt < 390);
  assert.equal(result.shuffle, 'on');
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(has(receiver, 'play_queue'), false);
});

/** A queue of `length` tracks served page by page; `broken` start: no answer there. */
const pagedQueue =
  (length, broken = -1) =>
  ({ range }) => {
    const [start, end] = range.split(',').map(Number);
    return start === broken
      ? []
      : [{ payload: tracks(1, length).slice(start, Math.min(end, start + 99) + 1) }];
  };
for (const [length, broken, qid, reads] of [
  [99, -1, 99, 1],
  [246, -1, 244, 3],
  [246, 100, 100, 2],
  [800, -1, 496, 5],
]) {
  test(`a queue of ${length} tracks${broken < 0 ? '' : ', a page missing'}: drawn among those read`, async (t) => {
    const receiver = await connect(t, {
      overrides: { 'player/get_queue': pagedQueue(length, broken) },
    });
    await play();
    assert.equal(count(receiver, 'get_queue'), reads);
    assert.ok(has(receiver, `play_queue?pid=${PID}&qid=${qid}`));
  });
}

test('a long queue read slowly: the draw does not wait for all of it', async (t) => {
  const receiver = await connect(t, {
    overrides: {
      'player/get_queue': (params) => [{ ...pagedQueue(500)(params)[0], delayMs: 100 }],
    },
  });
  await play();
  // 150 ms for the whole reading: the second page is cut short.
  assert.equal(count(receiver, 'get_queue'), 2);
  assert.ok(has(receiver, `play_queue?pid=${PID}&qid=100`));
});

// --- "stop" and "play" of HEOS around the change of queue ------------------------

/** HEOS says "stop" before it answers `command`, then "play" after `ms`. */
const stopThenPlay = (command, ms) => ({
  [command]: (receiver) => {
    state('stop')(receiver);
    setTimeout(() => state('play')(receiver), ms);
  },
});

test('"stop" before the queue is answered, "play" after: the queue is read then, the jump sent', async (t) => {
  let playing = false;
  const receiver = await connect(t, {
    overrides: {
      'player/get_queue': () => [{ payload: playing ? QUEUE : QUEUE.slice(0, 2) }],
    },
    during: {
      'browse/add_to_queue': (target) => {
        state('stop')(target);
        setTimeout(() => {
          playing = true;
          state('play')(target);
        }, 60);
      },
    },
  });
  const result = await play();
  assert.equal(result.shuffle, 'on');
  assert.ok(has(receiver, `play_queue?pid=${PID}&qid=4`));
});

test('"stop" before the queue is answered: the refused setting is still tried again', async (t) => {
  let reads = 0;
  const receiver = await connect(t, {
    overrides: {
      'player/get_play_mode': () => (reads++ === 0 ? [{ message: `pid=${PID}` }] : modeIs('off')),
    },
    during: stopThenPlay('browse/add_to_queue', 60),
  });
  const result = await play();
  assert.equal(result.shuffle, 'on');
  assert.ok(has(receiver, `play_queue?pid=${PID}&qid=4`));
});

test('"play" 3 s after the "stop": the jump is not lost (default times)', async (t) => {
  let playing = false;
  const receiver = await connect(t, {
    overrides: {
      'player/get_play_state': () => [{ message: `pid=${PID}&state=${playing ? 'play' : 'stop'}` }],
    },
    during: stopThenPlay('browse/add_to_queue', 3_000),
  });
  setTimeout(() => (playing = true), 3_000);
  __setTimingForTesting({ playModeTimeoutMs: 2_000, shufflePlayWaitMs: 10_000 });
  await play();
  assert.ok(has(receiver, `play_queue?pid=${PID}&qid=4`));
});

test('"play" never said by HEOS: asked for, the jump is not lost', async (t) => {
  let answer = 'stop';
  const receiver = await connect(t, {
    overrides: {
      'player/get_play_state': () => [{ message: `pid=${PID}&state=${answer}` }],
    },
    during: { 'browse/add_to_queue': state('stop') },
  });
  __setTimingForTesting({ shufflePlayWaitMs: 10_000, shufflePollMs: 20 });
  setTimeout(() => (answer = 'play'), 200);
  const startedAt = performance.now();
  await play();
  assert.ok(performance.now() - startedAt < 5_000);
  assert.ok(has(receiver, `play_queue?pid=${PID}&qid=4`));
  assert.ok(count(receiver, 'get_play_state') > 1);
});

test('HEOS never plays: no longer asked once the action is over', async (t) => {
  const receiver = await connect(t, {
    overrides: { 'player/get_play_state': () => [{ message: `pid=${PID}&state=stop` }] },
    during: { 'browse/add_to_queue': state('stop') },
  });
  __setTimingForTesting({ shufflePollMs: 20 });
  await play();
  // The last one asked is on its way.
  await new Promise((resolve) => setTimeout(resolve, 60));
  const asked = count(receiver, 'get_play_state');
  assert.ok(asked > 1);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(count(receiver, 'get_play_state'), asked);
  assert.ok(!has(receiver, 'play_queue'));
});

test('"stop" then "play" while the jump waits behind another request: sent after "play"', async (t) => {
  let playing = false;
  let jumpedWhilePlaying;
  const receiver = await connect(t, {
    overrides: { 'player/get_volume': () => [{ delayMs: 60 }] },
    during: {
      'player/play_queue': () => {
        jumpedWhilePlaying = playing;
      },
      'player/get_queue': (target) => {
        getHeos(ID).request(`player/get_volume?pid=${PID}`);
        target.during['player/get_volume'] = () => {
          setTimeout(() => state('stop')(target), 20);
          setTimeout(() => {
            playing = true;
            state('play')(target);
          }, 120);
        };
      },
    },
  });
  await play();
  assert.equal(jumpedWhilePlaying, true);
  assert.equal(count(receiver, 'play_queue'), 1);
  assert.ok(has(receiver, `play_queue?pid=${PID}&qid=4`));
});

test('a command from Gladys ends the wait for "play" at once', async (t) => {
  const receiver = await connect(t, {
    during: {
      'browse/add_to_queue': (target) => {
        state('stop')(target);
        setTimeout(() => press('next'), 50);
      },
    },
  });
  __setTimingForTesting({ shufflePlayWaitMs: 10_000 });
  const startedAt = performance.now();
  await play();
  assert.ok(performance.now() - startedAt < 5_000);
  assert.equal(has(receiver, 'play_queue'), false);
});

test('no time at all to wait for "play": given up at once, never a loop', async () => {
  const watch = watchPlayback(ID);
  watch.queued = true;
  watch.playState = 'stop';
  await assert.rejects(watch.whenPlaying(0), /playback stopped since this action started/);
  watch.playState = 'play';
  await watch.whenPlaying(0);
  watch.end();
});

test('HEOS stopping each time the jump is about to be sent: given up after 3 tries', async (t) => {
  const receiver = await connect(t, {
    overrides: { 'player/get_volume': () => [{ delayMs: 20 }] },
  });
  __setTimingForTesting({ shufflePlayWaitMs: 1_000 });
  const heos = getHeos(ID);
  const request = heos.request;
  let asked = 0;
  t.after(() => {
    heos.request = request;
  });
  heos.request = (command, options) => {
    if (!command.startsWith('player/play_queue')) {
      return request(command, options);
    }
    asked += 1;
    // Another request first; HEOS stops meanwhile, and plays again later.
    request(`player/get_volume?pid=${PID}`).then(() => {});
    state('stop')(receiver);
    setTimeout(() => state('play')(receiver), 60);
    return request(command, options);
  };
  await play();
  assert.equal(asked, 3);
  assert.equal(has(receiver, 'play_queue'), false);
});

// --- A pause while HEOS loads the list ---------------------------------------------

for (const shuffle of ['on', 'off']) {
  test(`a pause while the list loads, Shuffle "${shuffle}": sent once more after the answer`, async (t) => {
    const receiver = await connect(t, {
      during: { 'browse/add_to_queue': () => press('pause') },
    });
    // Once the list is sent, even the first second counts.
    __setTimingForTesting({ sameBlockMs: 60_000 });
    const result = await play({ shuffle });
    assert.equal(result.shuffle, shuffle);
    assert.equal(has(receiver, 'play_queue'), false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(count(receiver, 'state=pause'), 2);
  });
}

for (const [name, acts, pauses] of [
  ['then "play"', [() => press('pause'), () => press('play')], 1],
  ['then a favorite', [() => press('pause'), () => playHeosFavorite(ID, 1, 'main')], 1],
  ['twice', [() => press('pause'), () => press('pause')], 3],
  ['no pause but a power off', [() => press('power', 0)], 0],
]) {
  test(`a pause while the list loads, ${name}: ${pauses} sent in all`, async (t) => {
    const receiver = await connect(t, {
      // Answered after the whole of `acts`.
      overrides: { 'browse/add_to_queue': () => [{ delayMs: 40 }] },
      during: { 'browse/add_to_queue': () => acts.forEach((act) => act()) },
    });
    await play({ shuffle: 'off' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(count(receiver, 'state=pause'), pauses);
  });
}

test('a pause once the list is loaded, or while HEOS refuses it: not sent again', async (t) => {
  const after = await connect(t, { during: { 'player/get_queue': () => press('pause') } });
  await play();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(count(after, 'state=pause'), 1);
  __clearConnectionsForTesting();
  t.mock.restoreAll();
  const refused = await connect(t, {
    overrides: { 'browse/add_to_queue': () => [{ result: 'fail', message: 'eid=8&text=No' }] },
    during: { 'browse/add_to_queue': () => press('pause') },
  });
  await assert.rejects(play(), /HEOS refused/);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(count(refused, 'state=pause'), 1);
});

test('the pause sent again does not stop a scene launched after it was asked', async (t) => {
  let newer;
  const receiver = await connect(t, {
    overrides: { 'browse/add_to_queue': () => [{ delayMs: 40 }] },
    during: {
      'browse/add_to_queue': () => {
        press('pause');
        newer = watchPlayback(ID);
      },
    },
  });
  await play({ shuffle: 'off' });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(count(receiver, 'state=pause'), 2);
  assert.equal(newer.stopped, null);
  newer.end();
});
