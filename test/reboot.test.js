// -----------------------------------------------------------------------------
// "Reboot HEOS" (src/devices/reboot.js): the setting read again right before
// the command, one reboot at a time, the badge, and a real reconnection of
// the HEOS session after the socket drops.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {
  __setRebootClockForTesting,
  forgetReboot,
  heosRebootState,
  isHeosRebooting,
  noteHeosMatch,
  rebootHeos,
} from '../src/devices/reboot.js';
import { HEOS_MATCH, openHeosSession } from '../src/devices/heos-session.js';
import { onSetValue } from '../src/devices/commands.js';
import { connectDevice, disconnectDevice } from '../src/devices/session.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setSource } from '../src/devices/control.js';
import { FEATURE, featureExternalId, buildFeatures } from '../src/devices/features.js';
import { runTestConnectionAction } from '../src/devices/actions.js';
import {
  __clearConnectionsForTesting,
  __setConnectionForTesting,
  getHeos as __getHeos,
  __setHeosConnectionForTesting,
  __setTimingForTesting,
  setSession,
} from '../src/devices/registry.js';
import { reportHealth } from '../src/devices/transport.js';
import { SCENE_ACTION, createSceneActionHandlers } from '../src/scenes/actions.js';
import { normalizeConfig } from '../src/config.js';
import { createFakeGladys } from '../test-fixtures/fakeGladys.js';
import { createFakeHeosSession, createFakeTelnetClient } from '../test-fixtures/fakeClients.js';

const ID = 'avr:reboot';
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

// A clock that moves on every read (never two equal reads), plus jumps.
function createClock() {
  let now = 1_000;
  const clock = () => (now += 1);
  clock.advance = (ms) => {
    now += ms;
  };
  return clock;
}

const allowed = async () => normalizeConfig({ allow_heos_reboot: true });
const refused = async () => normalizeConfig({ allow_heos_reboot: false });

function setup({ heos = createFakeHeosSession(7), telnet = createFakeTelnetClient() } = {}) {
  __setConnectionForTesting(ID, telnet);
  __setHeosConnectionForTesting(ID, heos);
  setSession(ID, { host: '127.0.0.1', device: { external_id: ID, name: 'Salon' } });
  const clock = createClock();
  __setRebootClockForTesting(clock);
  return { heos, telnet, clock, gladys: createFakeGladys() };
}

test.afterEach(() => {
  __clearConnectionsForTesting();
});

test('setting off (the default): nothing sent, no reboot recorded, no badge', async () => {
  const { heos, gladys } = setup();
  await assert.rejects(
    () => rebootHeos(gladys, ID, { readConfig: refused }),
    /"Allow rebooting HEOS" is off .* nothing sent/,
  );
  await assert.rejects(
    () => rebootHeos(gladys, ID, { readConfig: async () => normalizeConfig({}) }),
    /is off/,
  );
  await assert.rejects(
    () =>
      rebootHeos(gladys, ID, {
        readConfig: async () => ({ allow_heos_reboot: 'true' }),
      }),
    /is off/,
    'only the boolean true allows it',
  );
  assert.deepEqual(heos.sent, []);
  assert.equal(heosRebootState(ID), null);
  assert.equal(isHeosRebooting(ID), false);
  assert.deepEqual(gladys.transports, []);
});

test('a configuration that cannot be read refuses the reboot, nothing sent', async () => {
  const { heos, gladys } = setup();
  await assert.rejects(
    () =>
      rebootHeos(gladys, ID, {
        readConfig: async () => {
          throw new Error('Gladys is away');
        },
      }),
    /could not be read \(Gladys is away\).*nothing sent/,
  );
  assert.deepEqual(heos.sent, []);
  assert.equal(heosRebootState(ID), null);
  // Refused, so a reboot right after is not blocked.
  await rebootHeos(gladys, ID, { readConfig: allowed });
  assert.deepEqual(heos.sent, ['system/reboot']);
});

test('the setting is read at every call, right before the command', async () => {
  const { heos, gladys } = setup();
  let reads = 0;
  let allow = true;
  const readConfig = async () => {
    reads += 1;
    return normalizeConfig({ allow_heos_reboot: allow });
  };
  await rebootHeos(gladys, ID, { readConfig });
  assert.equal(reads, 1);
  assert.deepEqual(heos.sent, ['system/reboot']);
  forgetReboot(ID);
  allow = false;
  await assert.rejects(() => rebootHeos(gladys, ID, { readConfig }), /is off/);
  assert.equal(reads, 2, 'read again, not cached');
  assert.deepEqual(heos.sent, ['system/reboot'], 'nothing more sent');
});

test('setting on: one system/reboot, the badge says rebooting, a second reboot is refused', async () => {
  const { heos, gladys, clock } = setup();
  reportHealth(gladys, ID, { telnetUp: true, heosMatch: HEOS_MATCH.MATCHED, host: 'h', port: 23 });
  await rebootHeos(gladys, ID, { readConfig: allowed });
  assert.deepEqual(heos.sent, ['system/reboot']);
  assert.equal(isHeosRebooting(ID), true);
  assert.equal(heosRebootState(ID).inProgress, true);

  // In progress: refused, whatever the clock says.
  await assert.rejects(
    () => rebootHeos(gladys, ID, { readConfig: allowed }),
    /already in progress, nothing sent/,
  );
  clock.advance(10 * 60_000);
  await assert.rejects(
    () => rebootHeos(gladys, ID, { readConfig: allowed }),
    /already in progress/,
  );
  assert.deepEqual(heos.sent, ['system/reboot'], 'sent once');

  // The socket drops (expected), then the player id is matched again.
  noteHeosMatch(gladys, ID, HEOS_MATCH.NONE);
  reportHealth(gladys, ID, { heosMatch: HEOS_MATCH.NONE });
  assert.equal(isHeosRebooting(ID), true);
  const during = gladys.transports.at(-1);
  assert.equal(during.transport, 'local');
  assert.equal(during.degraded, true);
  assert.match(during.message.fr, /HEOS redémarre/);
  assert.match(during.message.en, /HEOS is rebooting/);

  reportHealth(gladys, ID, { heosMatch: HEOS_MATCH.MATCHED });
  noteHeosMatch(gladys, ID, HEOS_MATCH.MATCHED);
  assert.equal(isHeosRebooting(ID), false);
  assert.deepEqual(gladys.transports.at(-1), { external_id: ID, transport: 'local' });
  // A later HEOS drop, unrelated to the reboot, shows the real badge.
  reportHealth(gladys, ID, { heosMatch: HEOS_MATCH.UNMATCHED });
  assert.match(gladys.transports.at(-1).message.en, /lists no player/, 'not "rebooting" any more');

  // Over, but less than 2 min since it was sent: refused.
  clock.advance(-10 * 60_000 + 30_000);
  await assert.rejects(
    () => rebootHeos(gladys, ID, { readConfig: allowed }),
    /was rebooted \d+ s ago, wait \d+ s .* nothing sent/,
  );
  assert.deepEqual(heos.sent, ['system/reboot']);

  // Past the pause: sent again.
  clock.advance(120_000);
  await rebootHeos(gladys, ID, { readConfig: allowed });
  assert.deepEqual(heos.sent, ['system/reboot', 'system/reboot']);
});

test('a MATCHED without a disconnect first does not end the reboot; the time cap does', async () => {
  __setTimingForTesting({ heosRebootMaxMs: 30 });
  const { heos, gladys } = setup();
  await rebootHeos(gladys, ID, { readConfig: allowed });
  noteHeosMatch(gladys, ID, HEOS_MATCH.MATCHED);
  assert.equal(isHeosRebooting(ID), true, 'HEOS answered the command, nothing dropped yet');
  await tick(60);
  assert.equal(isHeosRebooting(ID), false, 'given up: the badge shows the real state');
  assert.deepEqual(heos.sent, ['system/reboot']);
});

test('two reboots fired at once (scene and dashboard) send one command', async () => {
  const { heos, gladys } = setup();
  const results = await Promise.allSettled([
    rebootHeos(gladys, ID, { readConfig: allowed }),
    rebootHeos(gladys, ID, { readConfig: allowed }),
  ]);
  assert.deepEqual(
    results.map((r) => r.status),
    ['fulfilled', 'rejected'],
  );
  assert.match(results[1].reason.message, /already being sent, nothing sent/);
  assert.deepEqual(heos.sent, ['system/reboot']);
});

test('two Gladys devices of one receiver (same host) share the reboot and its pause', async () => {
  const { heos, gladys, clock } = setup();
  const other = createFakeHeosSession(7);
  __setConnectionForTesting('avr:manual', createFakeTelnetClient());
  __setHeosConnectionForTesting('avr:manual', other);
  setSession('avr:manual', { host: '127.0.0.1', device: { external_id: 'avr:manual' } });
  for (const id of [ID, 'avr:manual']) {
    reportHealth(gladys, id, { telnetUp: true, host: '127.0.0.1', port: 23 });
  }
  gladys.transports.length = 0;
  await rebootHeos(gladys, ID, { readConfig: allowed });
  await assert.rejects(
    () => rebootHeos(gladys, 'avr:manual', { readConfig: allowed }),
    /already in progress/,
  );
  assert.equal(isHeosRebooting('avr:manual'), true);
  assert.deepEqual(
    gladys.transports.map((t) => t.external_id).sort(),
    [ID, 'avr:manual'].sort(),
    'both badges say rebooting',
  );
  noteHeosMatch(gladys, 'avr:manual', HEOS_MATCH.NONE);
  noteHeosMatch(gladys, 'avr:manual', HEOS_MATCH.MATCHED);
  assert.equal(isHeosRebooting(ID), false);
  clock.advance(60_000);
  await assert.rejects(() => rebootHeos(gladys, 'avr:manual', { readConfig: allowed }), /wait/);
  assert.deepEqual(heos.sent, ['system/reboot']);
  assert.deepEqual(other.sent, []);
});

test('disconnectDevice: a reopened session keeps the reboot in progress, a deleted device forgets it', async () => {
  const { gladys, heos } = setup();
  await rebootHeos(gladys, ID, { readConfig: allowed });
  disconnectDevice(ID, { keepSaved: true });
  setup({ heos });
  assert.equal(isHeosRebooting(ID), true, 'still in progress after a reopen');
  await assert.rejects(() => rebootHeos(gladys, ID, { readConfig: allowed }), /in progress/);
  disconnectDevice(ID);
  setup({ heos });
  assert.equal(heosRebootState(ID), null);
  await rebootHeos(gladys, ID, { readConfig: allowed });
  assert.deepEqual(heos.sent, ['system/reboot', 'system/reboot']);
});

test('HEOS not connected, or lost while the setting was read: refused, nothing sent', async () => {
  const { heos, gladys } = setup();
  heos.setConnected(false);
  await assert.rejects(
    () => rebootHeos(gladys, ID, { readConfig: allowed }),
    /HEOS connection is down; nothing sent/,
  );
  heos.setConnected(true);
  await assert.rejects(
    () =>
      rebootHeos(gladys, ID, {
        readConfig: async () => {
          heos.setConnected(false);
          return normalizeConfig({ allow_heos_reboot: true });
        },
      }),
    /HEOS connection is down; nothing sent/,
  );
  assert.deepEqual(heos.sent, []);
  assert.equal(heosRebootState(ID), null);
  await assert.rejects(
    () => rebootHeos(createFakeGladys(), 'avr:nope', { readConfig: allowed }),
    /Unknown AVR/,
  );
});

test('the device button and the scene action go through the same gate', async () => {
  const { heos, gladys } = setup();
  const device = { external_id: ID };
  const feature = { external_id: featureExternalId(ID, FEATURE.REBOOT_HEOS) };
  await assert.rejects(
    () => onSetValue(gladys, { device, feature, value: 1, readConfig: refused }),
    /is off/,
  );
  assert.deepEqual(heos.sent, []);
  await onSetValue(gladys, { device, feature, value: 1, readConfig: allowed });
  assert.deepEqual(heos.sent, ['system/reboot']);
  forgetReboot(ID);

  const handlers = createSceneActionHandlers(() => normalizeConfig(), {
    gladys,
    readConfig: allowed,
  });
  await handlers[SCENE_ACTION.REBOOT_HEOS]({ avr: ID });
  assert.deepEqual(heos.sent, ['system/reboot', 'system/reboot']);
  await assert.rejects(
    () => handlers[SCENE_ACTION.REBOOT_HEOS]({ avr: 'avr:nope' }),
    /Unknown AVR/,
  );

  // Without a reader of its own, the gate asks the SDK: a fake without
  // getConfig() refuses.
  forgetReboot(ID);
  await assert.rejects(
    () => onSetValue(gladys, { device, feature, value: 1 }),
    /could not be read/,
  );
  assert.deepEqual(heos.sent, ['system/reboot', 'system/reboot']);
});

test('the Reboot HEOS feature: a push button, never a switch, on AVRs and HEOS speakers', () => {
  for (const heosOnly of [false, true]) {
    const feature = buildFeatures(ID, {}, { heosOnly }).find(
      (f) => f.external_id === featureExternalId(ID, FEATURE.REBOOT_HEOS),
    );
    assert.ok(feature, `heosOnly ${heosOnly}`);
    assert.equal(feature.category, 'button');
    assert.equal(feature.type, 'push');
    assert.notEqual(feature.type, 'binary');
    assert.equal(feature.read_only, false);
    assert.equal(feature.name, 'Reboot HEOS');
  }
});

test('"Test connection" says HEOS is rebooting while it is', async () => {
  const { heos, gladys, telnet } = setup();
  __setTimingForTesting({ heosRebootMaxMs: 60_000 });
  await rebootHeos(gladys, ID, { readConfig: allowed });
  noteHeosMatch(gladys, ID, HEOS_MATCH.NONE);
  heos.pid = null;
  // The action waits 1.5 s for the queries' answers.
  const answer = await runTestConnectionAction(gladys, {
    fields: { device: ID },
    config: normalizeConfig(),
  });
  assert.match(answer.en, /HEOS: rebooting \(asked from Gladys \d+ s ago\)/);
  assert.match(answer.fr, /HEOS : redémarre \(demandé depuis Gladys il y a \d+ s\)/);
  assert.ok(telnet.sent.length > 0, 'Telnet still queried');
});

test('forgetReboot: a reopened session keeps the pause, a deleted device loses it', async () => {
  const { gladys } = setup();
  await rebootHeos(gladys, ID, { readConfig: allowed });
  noteHeosMatch(gladys, ID, HEOS_MATCH.NONE);
  noteHeosMatch(gladys, ID, HEOS_MATCH.MATCHED);
  forgetReboot(ID, { keepCooldown: true });
  assert.equal(isHeosRebooting(ID), false);
  await assert.rejects(() => rebootHeos(gladys, ID, { readConfig: allowed }), /was rebooted/);
  forgetReboot(ID);
  assert.equal(heosRebootState(ID), null);
  await rebootHeos(gladys, ID, { readConfig: allowed });
  forgetReboot('avr:never');
});

// --- A real HEOS CLI socket: answer, drop, reconnection ----------------------

/**
 * A fake HEOS CLI that answers get_players, and on system/reboot answers
 * `result` then closes the client socket after `dropAfterMs` (the module
 * restarting). The server keeps listening: the client's reconnect finds
 * it again. `refuse` makes the server refuse connections for a while.
 */
async function startRebootingHeos({ result = 'success', dropAfterMs = 20, answer = true } = {}) {
  const received = [];
  const sockets = new Set();
  let connections = 0;
  const server = net.createServer((socket) => {
    connections += 1;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.setEncoding('utf8');
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split(/\r\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        received.push(line);
        if (line.includes('player/get_players')) {
          socket.write(
            `${JSON.stringify({ heos: { command: 'player/get_players', result: 'success', message: '' }, payload: [{ pid: 77, ip: '127.0.0.1', name: 'Salon', model: 'AVR-X2700H' }] })}\r\n`,
          );
        } else if (line.includes('system/reboot')) {
          if (answer) {
            socket.write(
              `${JSON.stringify({ heos: { command: 'system/reboot', result, message: result === 'fail' ? 'eid=12&text=Not%20allowed' : '' } })}\r\n`,
            );
          }
          if (result !== 'fail') {
            setTimeout(() => socket.destroy(), dropAfterMs);
          }
        }
      }
    });
  });
  const port = await new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve(server.address().port)),
  );
  return {
    port,
    received,
    connections: () => connections,
    close() {
      for (const socket of sockets) {
        socket.destroy();
      }
      server.close();
    },
  };
}

function openSession(gladys, fake, matches) {
  const session = openHeosSession(
    gladys,
    { external_id: ID, name: 'Salon' },
    {
      host: '127.0.0.1',
      zone: 'main',
      // The reconnect backoff floor is 1 s (src/denon/telnet.js): a
      // reconnection faster than that proves the reboot pace is used.
      config: normalizeConfig({ reconnect_interval_seconds: 1 }),
      isTelnetConnected: () => true,
      port: fake.port,
      expectedDisconnect: () => isHeosRebooting(ID),
      onMatchChange: (match) => {
        matches.push(match);
        reportHealth(gladys, ID, { heosMatch: match });
        noteHeosMatch(gladys, ID, match);
      },
    },
  );
  __setHeosConnectionForTesting(ID, session);
  setSession(ID, { host: '127.0.0.1', device: { external_id: ID, name: 'Salon' } });
  return session;
}

test('real socket: HEOS answers, drops, the session reconnects and re-matches; Telnet keeps working meanwhile', async (t) => {
  __setTimingForTesting({ heosRebootRetryMs: 150 });
  const fake = await startRebootingHeos();
  const gladys = createFakeGladys();
  const matches = [];
  const telnet = createFakeTelnetClient();
  __setConnectionForTesting(ID, telnet);
  reportHealth(gladys, ID, { telnetUp: true, host: '127.0.0.1', port: 23 });
  const session = openSession(gladys, fake, matches);
  t.after(() => {
    session.stop();
    fake.close();
  });
  for (let i = 0; i < 100 && session.pid == null; i += 1) {
    await tick(10);
  }
  assert.equal(session.pid, 77);

  await rebootHeos(gladys, ID, { readConfig: allowed });
  assert.equal(
    fake.received.filter((line) => line === 'heos://system/reboot').length,
    1,
    'sent once',
  );
  assert.equal(isHeosRebooting(ID), true);

  // The socket drops: the badge says rebooting, the Denon control still works.
  for (let i = 0; i < 100 && session.pid != null; i += 1) {
    await tick(10);
  }
  assert.equal(session.pid, null);
  assert.deepEqual(matches, [HEOS_MATCH.MATCHED, HEOS_MATCH.NONE]);
  const during = gladys.transports.at(-1);
  assert.equal(during.degraded, true);
  assert.match(during.message.en, /HEOS is rebooting/);
  assert.equal(isHeosRebooting(ID), true);
  setSource(ID, 'TV', 'main');
  assert.deepEqual(telnet.sent, ['SITV']);
  await assert.rejects(
    () => rebootHeos(gladys, ID, { readConfig: allowed }),
    /already in progress/,
  );

  // The reconnect at the reboot pace (150 ms here, under the 1 s backoff
  // floor) brings HEOS back and re-matches it.
  const droppedAt = performance.now();
  for (let i = 0; i < 300 && session.pid == null; i += 1) {
    await tick(10);
  }
  assert.equal(session.pid, 77, 'matched again after the reconnect');
  assert.ok(performance.now() - droppedAt < 800, 'reconnected at the reboot pace, not the backoff');
  assert.equal(fake.connections(), 2);
  assert.deepEqual(matches, [HEOS_MATCH.MATCHED, HEOS_MATCH.NONE, HEOS_MATCH.MATCHED]);
  assert.equal(isHeosRebooting(ID), false);
  assert.deepEqual(gladys.transports.at(-1), { external_id: ID, transport: 'local' });
  assert.equal(
    fake.received.filter((line) => line === 'heos://system/reboot').length,
    1,
    'still sent once',
  );
});

test('real socket: the socket drops before any answer: still a reboot in progress, no error', async (t) => {
  __setTimingForTesting({ heosRebootAnswerMs: 2_000 });
  const fake = await startRebootingHeos({ answer: false, dropAfterMs: 5 });
  const gladys = createFakeGladys();
  const matches = [];
  const session = openSession(gladys, fake, matches);
  t.after(() => {
    session.stop();
    fake.close();
  });
  for (let i = 0; i < 100 && session.pid == null; i += 1) {
    await tick(10);
  }
  const startedAt = performance.now();
  await rebootHeos(gladys, ID, { readConfig: allowed });
  assert.ok(performance.now() - startedAt < 1_500, 'resolved on the drop, not on the 2 s timeout');
  assert.equal(isHeosRebooting(ID), true);
});

test('real socket: HEOS refuses (result=fail): the error names it, the slot is given back', async (t) => {
  const fake = await startRebootingHeos({ result: 'fail' });
  const gladys = createFakeGladys();
  const matches = [];
  const session = openSession(gladys, fake, matches);
  t.after(() => {
    session.stop();
    fake.close();
  });
  for (let i = 0; i < 100 && session.pid == null; i += 1) {
    await tick(10);
  }
  await assert.rejects(
    () => rebootHeos(gladys, ID, { readConfig: allowed }),
    /HEOS refused the reboot \(Not allowed\)/,
  );
  assert.equal(isHeosRebooting(ID), false);
  assert.equal(heosRebootState(ID), null, 'refused: no pause before the next try');
  assert.equal(session.pid, 77, 'still connected');
  assert.deepEqual(gladys.transports.at(-1)?.degraded, undefined, 'no rebooting badge left');
});

test('real socket: no answer and the connection still up = "sent, not confirmed", short pause', async (t) => {
  __setTimingForTesting({ heosRebootAnswerMs: 100, heosRebootUnconfirmedCooldownMs: 300 });
  const fake = await startRebootingHeos({ answer: false, dropAfterMs: 10_000 });
  const gladys = createFakeGladys();
  const matches = [];
  const session = openSession(gladys, fake, matches);
  t.after(() => {
    session.stop();
    fake.close();
  });
  for (let i = 0; i < 100 && session.pid == null; i += 1) {
    await tick(10);
  }
  reportHealth(gladys, ID, { telnetUp: true, host: '127.0.0.1', port: 23 });
  const startedAt = performance.now();
  await rebootHeos(gladys, ID, { readConfig: allowed });
  const took = performance.now() - startedAt;
  assert.ok(took >= 90 && took < 1_000, `the answer wait is the configured one (${took} ms)`);
  assert.equal(fake.received.filter((line) => line === 'heos://system/reboot').length, 1);
  assert.equal(isHeosRebooting(ID), false, 'not held in progress');
  assert.equal(heosRebootState(ID).inProgress, false);
  assert.deepEqual(gladys.transports.at(-1), { external_id: ID, transport: 'local' });
  await assert.rejects(() => rebootHeos(gladys, ID, { readConfig: allowed }), /wait 1 s/);
  await tick(350);
  await rebootHeos(gladys, ID, { readConfig: allowed });
  assert.equal(fake.received.filter((line) => line === 'heos://system/reboot').length, 2);
});

test('real socket (r1 B1): a HEOS request left unanswered does not hold the reboot back', async (t) => {
  __setTimingForTesting({ heosRebootAnswerMs: 200 });
  const fake = await startRebootingHeos();
  const gladys = createFakeGladys();
  const matches = [];
  const session = openSession(gladys, fake, matches);
  t.after(() => {
    session.stop();
    fake.close();
  });
  for (let i = 0; i < 100 && session.pid == null; i += 1) {
    await tick(10);
  }
  // A browse the fake never answers: the queue is held for 15 s.
  const stuck = session.request('browse/get_music_sources');
  stuck.catch(() => {});
  await tick(20);
  assert.ok(fake.received.includes('heos://browse/get_music_sources'));

  const pressedAt = performance.now();
  await rebootHeos(gladys, ID, { readConfig: allowed });
  const answeredAt = performance.now() - pressedAt;
  assert.ok(answeredAt < 500, `the action returns at once (${answeredAt} ms)`);
  assert.equal(
    fake.received.filter((line) => line === 'heos://system/reboot').length,
    1,
    'sent while the queue is held',
  );
  assert.equal(isHeosRebooting(ID), true);
  for (let i = 0; i < 100 && session.pid != null; i += 1) {
    await tick(10);
  }
  assert.equal(session.pid, null, 'the socket dropped: the reboot happened');
});

// --- The full session wiring (src/devices/session.js) ------------------------

test('full session: the reboot ends by the HEOS match of session.js, the badge survives a reopen', async (t) => {
  // connectDevice() reads Deviceinfo.xml and /data (./power.js): neither here.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'denon-reboot-'));
  const env = { ...process.env };
  process.env.DENON_DEVICEINFO_PORTS = '';
  process.env.DENON_POWER_FILE = path.join(dir, 'power-modes.json');
  __setTimingForTesting({ heosRebootRetryMs: 150, powerProbeMs: 50, powerProbeRetryMs: 50 });
  const telnetServer = net.createServer((socket) => socket.write('ZMON\r'));
  const telnetPort = await new Promise((resolve) =>
    telnetServer.listen(0, '127.0.0.1', () => resolve(telnetServer.address().port)),
  );
  const fake = await startRebootingHeos();
  process.env.DENON_HEOS_PORT = String(fake.port);
  const gladys = createFakeGladys();
  const device = {
    external_id: ID,
    name: 'Salon',
    params: [{ name: 'IP_ADDRESS', value: '127.0.0.1' }],
  };
  const config = normalizeConfig({ port: telnetPort, reconnect_interval_seconds: 1 });
  t.after(async () => {
    disconnectDevice(ID);
    telnetServer.close();
    fake.close();
    process.env.DENON_DEVICEINFO_PORTS = env.DENON_DEVICEINFO_PORTS ?? '';
    process.env.DENON_POWER_FILE = env.DENON_POWER_FILE ?? '';
    process.env.DENON_HEOS_PORT = env.DENON_HEOS_PORT ?? '';
    await fs.rm(dir, { recursive: true, force: true });
  });
  connectDevice(gladys, device, config);
  const heosOf = () => __getHeos(ID);
  for (let i = 0; i < 200 && heosOf()?.pid == null; i += 1) {
    await tick(10);
  }
  assert.equal(heosOf().pid, 77);

  await rebootHeos(gladys, ID, { readConfig: allowed });
  for (let i = 0; i < 200 && heosOf()?.pid != null; i += 1) {
    await tick(10);
  }
  assert.equal(heosOf().pid, null, 'dropped');
  assert.equal(isHeosRebooting(ID), true);
  assert.match(gladys.transports.at(-1).message.en, /HEOS is rebooting/);

  // Reopened during the outage (zone or port changed): still rebooting.
  disconnectDevice(ID, { keepSaved: true });
  gladys.transports.length = 0;
  connectDevice(
    gladys,
    device,
    normalizeConfig({ port: telnetPort, reconnect_interval_seconds: 1, zone: 'zone2' }),
  );
  for (let i = 0; i < 300 && heosOf()?.pid == null; i += 1) {
    await tick(10);
  }
  assert.equal(heosOf().pid, 77, 'matched again by the new session');
  assert.equal(isHeosRebooting(ID), false, 'ended by session.js telling the match');
  assert.ok(
    gladys.transports.some((entry) => entry.message?.en.includes('HEOS is rebooting')),
    'the reopened session reported the rebooting badge',
  );
  assert.deepEqual(gladys.transports.at(-1), { external_id: ID, transport: 'local' });
});
