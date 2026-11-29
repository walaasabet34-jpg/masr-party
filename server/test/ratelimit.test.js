// R-23 / R-15c: token buckets and the client key behind the proxy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLimiter, clientKey, forwardedHops } from '../lib/ratelimit.js';

test('bucket: spends, refuses when empty, refills over time', () => {
  let t = 0;
  const l = createLimiter({ capacity: 30, refillPerMin: 30, now: () => t });
  for (let i = 0; i < 10; i++) assert.ok(l.take('ip', 3)); // 10 failed lookups x3 = 30
  assert.equal(l.take('ip', 3), false);
  assert.ok(l.take('other', 3)); // keys are independent
  t += 6000; // 6 s -> 3 tokens back
  assert.ok(l.take('ip', 3));
  assert.equal(l.take('ip', 3), false);
});

test('bucket: cheap successful joins let a 20-player party in from one IP', () => {
  const l = createLimiter({ capacity: 30, refillPerMin: 30, now: () => 0 });
  for (let i = 0; i < 20; i++) assert.ok(l.take('home-wifi', 0.2) && l.take('home-wifi', 0.2)); // peek + join each
});

test('bucket: memory is capped and sweep forgets idle keys', () => {
  let t = 0;
  const l = createLimiter({ capacity: 5, refillPerMin: 60, maxKeys: 3, now: () => t });
  ['a', 'b', 'c', 'd'].forEach((k) => l.take(k, 1));
  assert.equal(l.size, 3);
  t += 60000;
  l.sweep();
  assert.equal(l.size, 0);
});

test('client key: never trusts the left side of X-Forwarded-For', () => {
  const req = (xff, remote = '10.0.0.1') => ({ headers: xff ? { 'x-forwarded-for': xff } : {}, socket: { remoteAddress: remote } });
  assert.equal(clientKey(req('6.6.6.6, 41.33.1.2'), 1), '41.33.1.2'); // a forged first entry is ignored
  assert.equal(clientKey(req('41.33.1.2'), 1), '41.33.1.2');
  assert.equal(clientKey(req(null, '::ffff:127.0.0.1'), 1), '127.0.0.1'); // local: socket address
  assert.equal(clientKey(req('2001:db8:1:2:aaaa::1'), 1), '2001:db8:1:2::/64');
  assert.equal(clientKey(req('2001:db8:1:2:bbbb::9'), 1), '2001:db8:1:2::/64');
  assert.equal(clientKey(req('a, b, c'), 2), 'b');
  assert.equal(forwardedHops(req('a, b')), 2);
});
