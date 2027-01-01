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
import { cancelAnnouncement, playAnnouncement } from '../src/devices/announcements.js';
import { watchPlayback } from '../src/devices/takeover.js';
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
  __setTimingForTesting({ zoneSwitchDelayMs: 0, playModeTimeoutMs: 150 });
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
  'a reboot of HEOS': () => getHeos(ID).requestNow('system/reboot'),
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
const media = (payload) => (receiver) =>
  receiver.fake.push('player/get_now_playing_media', '', payload);
const radio = (mid) => media({ type: 'station', station: 'FIP', sid: 3, mid });
const FROM_THE_RECEIVER = {
  'a pause': [state('pause')],
  'a stop': [state('play'), state('stop')],
  'the power off': [() => updateState(ID, { power: 0 })],
  'another input': [() => updateState(ID, { source: 'SAT/CBL' })],
  'a radio': [media({ type: 'song', sid: 30, mid: 'x' }), radio('s1')],
  'another radio than before': [radio('s1'), radio('s2')],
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

const NOTHING_NEW = {
  'the radio of before still named': [radio('s1')],
  'the radio of before, then the playlist': [
    radio('s1'),
    media({ type: 'song', sid: 30, mid: 'x' }),
  ],
  'another receiver switched off': [
    () => {
      updateState('avr:other', { power: 1 });
      updateState('avr:other', { power: 0 });
    },
  ],
  'the first answer about what plays': [radio('s1')],
  'the switch to HEOS reported late': [() => updateState(ID, { source: 'NET' })],
  'the stop of the replaced queue, then play': [
    state('stop'),
    (receiver) => setTimeout(() => state('play')(receiver), 50),
  ],
};
for (const [name, signals] of Object.entries(NOTHING_NEW)) {
  test(`${name}: the jump is still sent`, async (t) => {
    const receiver = await connect(t, {
      // What played before is not known until the first answer.
      overrides: name.startsWith('the first answer')
        ? { 'player/get_now_playing_media': () => [] }
        : {},
      during: {
        'player/get_queue': (target) => signals.forEach((signal) => signal(target)),
      },
    });
    if (name.startsWith('the radio of before')) {
      radio('s1')(receiver);
    }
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
  __setTimingForTesting({ playModeTimeoutMs: 10_000 });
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

test('something else played before the setting: set all the same, but no jump', async (t) => {
  const receiver = await connect(t, {
    during: { 'browse/browse': () => playHeosFavorite(ID, 1, 'main') },
  });
  const result = await play();
  assert.equal(result.shuffle, 'on');
  assert.ok(has(receiver, 'set_play_mode'));
  assert.ok(has(receiver, 'add_to_queue'));
  assert.equal(has(receiver, 'play_queue'), false);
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

for (const [name, act] of Object.entries({
  'a pause from Gladys': () => press('pause'),
  'a power off from Gladys': () => press('power', 0),
  'a power off from the remote': () => updateState(ID, { power: 0 }),
})) {
  for (const command of ['browse/browse', 'player/get_play_mode']) {
    for (const shuffle of ['on', 'off']) {
      test(`${name} during ${command}, Shuffle "${shuffle}": the music is never started`, async (t) => {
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
}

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
  return import('../src/devices/takeover.js').then(({ noteHeosCommand }) => {
    noteHeosCommand(ID, 'browse/add_to_queue?pid=1&aid=4', first);
    assert.deepEqual([first.replaced, second.replaced], [null, null]);
    noteHeosCommand(ID, 'browse/add_to_queue?pid=1&aid=4', second);
    assert.match(first.replaced, /something else was played/);
    assert.deepEqual([second.replaced, other.replaced], [null, null]);
    for (const watch of [first, second, other]) {
      watch.end();
    }
  });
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
