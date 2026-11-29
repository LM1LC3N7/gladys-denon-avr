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
import { setSource } from '../src/devices/control.js';
import { FEATURE, featureExternalId, buildFeatures } from '../src/devices/features.js';
import { runTestConnectionAction } from '../src/devices/actions.js';
import {
  __clearConnectionsForTesting,
  __setConnectionForTesting,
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
  assert.match(results[1].reason.message, /already in progress/);
  assert.deepEqual(heos.sent, ['system/reboot']);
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
      // The reconnect backoff floor is 1 s (src/denon/telnet.js).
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

  // The existing reconnect (1 s backoff) brings HEOS back and re-matches it.
  for (let i = 0; i < 300 && session.pid == null; i += 1) {
    await tick(10);
  }
  assert.equal(session.pid, 77, 'matched again after the reconnect');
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

test('real socket: no answer at all keeps the reboot in progress after the wait', async (t) => {
  __setTimingForTesting({ heosRebootAnswerMs: 50 });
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
  await rebootHeos(gladys, ID, { readConfig: allowed });
  assert.equal(isHeosRebooting(ID), true);
  assert.equal(fake.received.filter((line) => line === 'heos://system/reboot').length, 1);
});
