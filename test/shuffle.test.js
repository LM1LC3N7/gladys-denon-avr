// "Shuffle" of the "AVR: play from …" scene actions (src/devices/play-mode.js),
// against a fake HEOS CLI.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parsePlayMode } from '../src/heos/protocol.js';
import { createSceneActionHandlers } from '../src/scenes/actions.js';
import {
  __clearConnectionsForTesting,
  __setLastKnownStateForTesting,
  __setTimingForTesting,
} from '../src/devices/registry.js';
import { playAnnouncement, cancelAnnouncement } from '../src/devices/announcements.js';
import { normalizeConfig } from '../src/config.js';
import { FAKE_PID as PID, connectFakeHeos, sentOf } from '../test-fixtures/fakeHeos.js';
import { qobuzReceiver } from '../test-fixtures/qobuzReceiver.js';

const ID = 'avr:shuffle';
const handlers = createSceneActionHandlers(() => normalizeConfig());
const QUEUE = [11, 12, 13, 14].map((qid) => ({ song: `Track ${qid}`, qid }));

test.afterEach(() => {
  __clearConnectionsForTesting();
});

/** A receiver in the play mode `mode`, its queue `queue`; `overrides` as in qobuzReceiver(). */
function connect(t, { mode = 'repeat=off&shuffle=off', queue = QUEUE, overrides = {}, ...rest }) {
  return connectFakeHeos(
    t,
    ID,
    qobuzReceiver({
      ...rest,
      overrides: {
        'player/get_play_mode': () => [{ message: `pid=${PID}&${mode}` }],
        'player/get_queue': () => [{ payload: queue }],
        ...overrides,
      },
    }),
  );
}

/** Play the fixture's library playlist with these fields. */
const play = (fields = {}) => handlers.play_qobuz({ avr: ID, name: 'Jazz du matin', ...fields });

const STEPS = /(get|set)_play_mode|add_to_queue|play_stream|get_queue|play_queue/;
/** What the fake received about the play mode and the queue, in order. */
const steps = (fake) =>
  fake.received.filter((line) => STEPS.test(line)).map((line) => line.slice('heos://'.length));
const GET = `player/get_play_mode?pid=${PID}`;
const ADD = `browse/add_to_queue?pid=${PID}&sid=30&cid=PL-1001&aid=4`;
const READ_QUEUE = `player/get_queue?pid=${PID}&range=0,99`;
const set = (repeat, shuffle) =>
  `player/set_play_mode?pid=${PID}&repeat=${repeat}&shuffle=${shuffle}`;
const jump = (qid) => `player/play_queue?pid=${PID}&qid=${qid}`;

/** The warnings logged during the test. */
function warnings(t) {
  const lines = [];
  for (const method of ['log', 'warn', 'error']) {
    t.mock.method(console, method, (...args) => lines.push(args.join(' ')));
  }
  return lines;
}

test('"play from a HEOS service" saved before the shuffle field: only the playlist is queued', async (t) => {
  const fake = await connect(t, {});
  const result = await handlers.play_heos_service({ avr: ID, name: 'Jazz du matin' });
  assert.deepEqual(steps(fake), [ADD]);
  assert.equal('shuffle' in result, false);
});

test('a scene saved before the shuffle field, or "Do not change": only the playlist is queued', async (t) => {
  const fake = await connect(t, {});
  const before = await play();
  const keep = await play({ shuffle: 'keep' });
  assert.deepEqual(steps(fake), [ADD, ADD]);
  assert.deepEqual(before, {
    played: 'Jazz du matin',
    artist: '',
    type: 'playlist',
    method: 'library',
  });
  assert.deepEqual(keep, before);
});

test('"Yes": shuffle on before the queue, the repeat kept, then a random first track', async (t) => {
  const fake = await connect(t, { mode: 'repeat=on_all&shuffle=off' });
  t.mock.method(Math, 'random', () => 0.99);
  const result = await play({ shuffle: 'on' });
  assert.deepEqual(steps(fake), [GET, set('on_all', 'on'), ADD, READ_QUEUE, jump(14)]);
  assert.equal(result.shuffle, 'on');
  assert.equal(result.played, 'Jazz du matin');
});

test('the draw falls on the first track: it already plays, no jump', async (t) => {
  const fake = await connect(t, {});
  t.mock.method(Math, 'random', () => 0);
  await play({ shuffle: 'on' });
  assert.deepEqual(steps(fake), [GET, set('off', 'on'), ADD, READ_QUEUE]);
});

test('"No": shuffle off, the repeat kept, the playlist from its start', async (t) => {
  const fake = await connect(t, { mode: 'repeat=on_one&shuffle=on' });
  const result = await play({ shuffle: 'off' });
  assert.deepEqual(steps(fake), [GET, set('on_one', 'off'), ADD]);
  assert.equal(result.shuffle, 'off');
});

test('the shuffle already in place is not written again', async (t) => {
  const fake = await connect(t, { mode: 'repeat=on_all&shuffle=on' });
  t.mock.method(Math, 'random', () => 0.5);
  const result = await play({ shuffle: 'on' });
  assert.deepEqual(steps(fake), [GET, ADD, READ_QUEUE, jump(13)]);
  assert.equal(result.shuffle, 'on');
});

test('the play mode cannot be read, or has no known repeat: nothing written, the playlist plays', async (t) => {
  const replies = [
    [{ result: 'fail', message: `eid=2&text=ID Not Valid&pid=${PID}` }],
    [{ message: `pid=${PID}&shuffle=off` }],
    [{ message: `pid=${PID}&repeat=sometimes&shuffle=off` }],
  ];
  let reads = 0;
  const expected = [/ID Not Valid/, /no repeat mode/, /no repeat mode/];
  const fake = await connect(t, {
    overrides: { 'player/get_play_mode': () => replies[Math.floor(reads++ / 2)] },
  });
  const logged = warnings(t);
  for (const reason of expected) {
    fake.received.length = 0;
    logged.length = 0;
    const result = await play({ shuffle: 'on' });
    assert.deepEqual(steps(fake), [GET, ADD, GET]);
    assert.equal(result.shuffle, 'failed');
    assert.match(logged.join('\n'), /shuffle "on" could not be confirmed, the music starts anyway/);
    assert.match(logged.join('\n'), reason);
  }
});

test('the setting refused: the playlist plays anyway, without a jump', async (t) => {
  const fake = await connect(t, {
    overrides: {
      'player/set_play_mode': () => [
        { result: 'fail', message: `eid=13&text=Processing previous command&pid=${PID}` },
      ],
    },
  });
  const logged = warnings(t);
  const result = await play({ shuffle: 'on' });
  assert.deepEqual(steps(fake), [GET, set('off', 'on'), ADD, GET, set('off', 'on')]);
  assert.equal(result.shuffle, 'failed');
  assert.match(logged.join('\n'), /Processing previous command/);
});

test('a play mode never answered holds the music for a short while only', async (t) => {
  __setTimingForTesting({ playModeTimeoutMs: 50, heosRequestTimeoutMs: 20_000 });
  const fake = await connect(t, { overrides: { 'player/get_play_mode': () => [] } });
  warnings(t);
  const startedAt = performance.now();
  const result = await play({ shuffle: 'on' });
  assert.ok(performance.now() - startedAt < 10_000);
  assert.deepEqual(steps(fake), [GET, ADD, GET]);
  assert.equal(result.shuffle, 'failed');
});

test('the queue unreadable, without ids, or the jump refused: the action still succeeds', async (t) => {
  const queues = [
    [{ result: 'fail', message: `eid=8&text=Info obtaining error&pid=${PID}` }],
    [{ payload: [{ song: 'A' }, { song: 'B' }] }],
    [{ payload: [] }],
    [{ payload: QUEUE }],
  ];
  const fake = await connect(t, {
    overrides: {
      'player/get_queue': () => queues.shift(),
      'player/play_queue': () => [{ result: 'fail', message: `eid=9&text=Nope&pid=${PID}` }],
    },
  });
  t.mock.method(Math, 'random', () => 0.99);
  const logged = warnings(t);
  for (const last of [READ_QUEUE, READ_QUEUE, READ_QUEUE, jump(14)]) {
    fake.received.length = 0;
    const result = await play({ shuffle: 'on' });
    assert.equal(steps(fake).at(-1), last);
    assert.equal(result.shuffle, 'on');
  }
  assert.equal(logged.filter((line) => /no random first track/.test(line)).length, 2);
});

test('"Play next", "Add to the end", a single track and a radio leave the setting alone', async (t) => {
  const fake = await connect(t, {});
  const ignored = [
    await play({ shuffle: 'on', mode: 'next' }),
    await play({ shuffle: 'on', mode: 'append' }),
    await handlers.play_heos_service({
      avr: ID,
      service: 'deezer',
      kind: 'track',
      name: 'Creep',
      shuffle: 'on',
    }),
    await handlers.play_heos_service({
      avr: ID,
      service: 'tunein',
      kind: 'radio',
      name: 'FIP',
      shuffle: 'on',
    }),
  ];
  assert.deepEqual(
    ignored.map((result) => result.shuffle),
    ['ignored', 'ignored', 'ignored', 'ignored'],
  );
  assert.equal(steps(fake).length, 4);
  assert.deepEqual(sentOf(fake, 'player/get_play_mode'), []);
  assert.deepEqual(sentOf(fake, 'player/set_play_mode'), []);
});

test("an artist: its tracks are shuffled, its radio is not; another service's album too", async (t) => {
  const fake = await connect(t, { artist: 'radio' });
  const radio = await play({ kind: 'artist', name: 'Céline Dion', shuffle: 'on' });
  assert.equal(radio.shuffle, 'ignored');
  assert.deepEqual(sentOf(fake, 'player/set_play_mode'), []);

  const album = await handlers.play_heos_service({
    avr: ID,
    service: 'tidal',
    kind: 'latest_album',
    name: 'Céline Dion',
    shuffle: 'on',
  });
  assert.equal(album.shuffle, 'on');
  assert.equal(sentOf(fake, 'player/set_play_mode').length, 1);
});

test("an artist's popular tracks are shuffled", async (t) => {
  const fake = await connect(t, { artist: 'albums' });
  const result = await play({ kind: 'artist', name: 'Céline Dion', shuffle: 'on' });
  assert.equal(result.method, 'top_tracks');
  assert.equal(result.shuffle, 'on');
  assert.equal(sentOf(fake, 'player/set_play_mode').length, 1);
});

test('an announcement after a shuffled playlist never touches the play mode', async (t) => {
  const fake = await connect(t, {});
  await play({ shuffle: 'on' });
  fake.received.length = 0;
  __setLastKnownStateForTesting(ID, { playback_state: 1 });
  t.after(() => cancelAnnouncement(ID));
  await playAnnouncement(ID, 'http://gladys.test/tts.mp3', normalizeConfig());
  for (let i = 0; i < 100 && sentOf(fake, 'browse/play_stream').length === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(sentOf(fake, 'browse/play_stream').length, 1);
  assert.deepEqual(sentOf(fake, 'player/set_play_mode'), []);
});

test('the play mode of a message: only the values of the CLI spec', () => {
  assert.deepEqual(parsePlayMode({ repeat: 'on_one', shuffle: 'on' }), {
    repeat: 'on_one',
    shuffle: 'on',
  });
  assert.deepEqual(parsePlayMode({ repeat: 'x' }), { repeat: null, shuffle: null });
  assert.deepEqual(parsePlayMode(undefined), { repeat: null, shuffle: null });
});

test('manifest: both actions offer "Shuffle", optional, "Do not change" by default', () => {
  const manifest = JSON.parse(
    readFileSync(new URL('../gladys-assistant-integration.json', import.meta.url), 'utf8'),
  );
  for (const key of ['play_qobuz', 'play_heos_service']) {
    const action = manifest.scene_actions.find((entry) => entry.key === key);
    const field = action.fields.find((entry) => entry.key === 'shuffle');
    assert.equal(field.type, 'select');
    assert.equal(field.required, false);
    assert.equal(field.default, 'keep');
    assert.deepEqual(
      field.options.map((option) => [option.value, option.label.fr]),
      [
        ['keep', 'Ne pas changer'],
        ['on', 'Oui'],
        ['off', 'Non'],
      ],
    );
    assert.ok(action.outputs.some((output) => output.key === 'shuffle'));
  }
});
