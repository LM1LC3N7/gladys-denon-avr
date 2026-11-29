import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTransport,
  reportHealth,
  forgetHealth,
  CONNECTION_FAILURE_THRESHOLD,
} from '../src/devices/transport.js';
import { HEOS_MATCH } from '../src/devices/heos-session.js';
import { __clearConnectionsForTesting } from '../src/devices/registry.js';
import { createFakeGladys } from '../test-fixtures/fakeGladys.js';

const ID = 'avr:abc';
const BASE = { host: '192.168.1.50', port: 23, telnetFailures: 0, heosMatch: HEOS_MATCH.NONE };

test.afterEach(() => {
  __clearConnectionsForTesting();
});

test('computeTransport: Telnet up is local and nominal', () => {
  assert.deepEqual(computeTransport(ID, { ...BASE, telnetUp: true }), {
    external_id: ID,
    transport: 'local',
  });
  assert.deepEqual(
    computeTransport(ID, { ...BASE, telnetUp: true, heosMatch: HEOS_MATCH.MATCHED }),
    { external_id: ID, transport: 'local' },
  );
});

test('computeTransport: HEOS answering with no player at our IP is a degraded local badge', () => {
  const entry = computeTransport(ID, { ...BASE, telnetUp: true, heosMatch: HEOS_MATCH.UNMATCHED });
  assert.equal(entry.transport, 'local');
  assert.equal(entry.degraded, true);
  assert.match(entry.message.en, /192\.168\.1\.50/);
  assert.ok(entry.message.fr);
});

test('computeTransport: a HEOS reboot asked from Gladys is "rebooting", never "no player" or "unreachable"', () => {
  for (const heosMatch of [HEOS_MATCH.NONE, HEOS_MATCH.UNMATCHED]) {
    const avr = computeTransport(ID, { ...BASE, telnetUp: true, heosMatch, heosRebooting: true });
    assert.equal(avr.transport, 'local');
    assert.equal(avr.degraded, true);
    assert.match(avr.message.fr, /HEOS redémarre/);
    const speaker = computeTransport(ID, {
      ...BASE,
      telnetUp: false,
      heosOnly: true,
      heosMatch,
      heosRebooting: true,
    });
    assert.equal(speaker.transport, 'local');
    assert.equal(speaker.degraded, true);
    assert.match(speaker.message.en, /HEOS is rebooting/);
  }
  // Matched again: nominal, the flag no longer matters.
  assert.deepEqual(
    computeTransport(ID, {
      ...BASE,
      telnetUp: true,
      heosMatch: HEOS_MATCH.MATCHED,
      heosRebooting: true,
    }),
    { external_id: ID, transport: 'local' },
  );
  // An unanswered power command still comes first.
  assert.match(
    computeTransport(ID, { ...BASE, telnetUp: true, heosRebooting: true, powerUnconfirmed: 'ZMON' })
      .message.en,
    /ZMON/,
  );
  // An AVR whose Telnet is down too: its reachability is Telnet's, unchanged.
  assert.equal(
    computeTransport(ID, { ...BASE, telnetUp: false, telnetFailures: 5, heosRebooting: true })
      .transport,
    'unreachable',
  );
});

test('computeTransport: an AVR with Telnet down but HEOS matched is degraded, not unreachable', () => {
  assert.equal(
    computeTransport(ID, {
      ...BASE,
      telnetUp: false,
      telnetFailures: CONNECTION_FAILURE_THRESHOLD - 1,
      heosMatch: HEOS_MATCH.MATCHED,
    }),
    null,
    'not before the failure threshold: HEOS often answers before Telnet',
  );
  const entry = computeTransport(ID, {
    ...BASE,
    telnetUp: false,
    telnetFailures: 10,
    heosMatch: HEOS_MATCH.MATCHED,
  });
  assert.equal(entry.transport, 'local');
  assert.equal(entry.degraded, true);
  assert.match(entry.message.fr, /HEOS/);
});

test('computeTransport: both down is unreachable only past the failure threshold', () => {
  assert.equal(
    computeTransport(ID, {
      ...BASE,
      telnetUp: false,
      telnetFailures: CONNECTION_FAILURE_THRESHOLD - 1,
    }),
    null,
    'a receiver still waking up is not reported yet',
  );
  const entry = computeTransport(ID, {
    ...BASE,
    telnetUp: false,
    telnetFailures: CONNECTION_FAILURE_THRESHOLD,
  });
  assert.equal(entry.transport, 'unreachable');
  assert.equal(entry.degraded, undefined);
});

test('reportHealth publishes each badge change once, per device', async () => {
  const gladys = createFakeGladys();
  reportHealth(gladys, ID, { telnetUp: true, telnetFailures: 0, host: '10.0.0.2', port: 23 });
  reportHealth(gladys, ID, { telnetUp: true, telnetFailures: 0 });
  reportHealth(gladys, 'avr:other', { telnetUp: true, host: '10.0.0.3', port: 23 });
  reportHealth(gladys, ID, { telnetUp: false, telnetFailures: 1 });
  reportHealth(gladys, ID, { telnetUp: false, telnetFailures: 3 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    gladys.transports.map((t) => [t.external_id, t.transport]),
    [
      [ID, 'local'],
      ['avr:other', 'local'],
      [ID, 'unreachable'],
    ],
  );
});

test('reportHealth republishes after forgetHealth (a reopened session) and after a failed publish', async () => {
  const gladys = createFakeGladys();
  let fail = true;
  gladys.publishTransports = async (entries) => {
    if (fail) {
      throw new Error('Gladys down');
    }
    gladys.transports.push(...entries);
  };
  reportHealth(gladys, ID, { telnetUp: true, host: '10.0.0.2', port: 23 });
  await new Promise((resolve) => setImmediate(resolve));
  fail = false;
  reportHealth(gladys, ID, { telnetUp: true });
  forgetHealth(ID);
  reportHealth(gladys, ID, { telnetUp: true, host: '10.0.0.2', port: 23 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(gladys.transports.length, 2);
});
