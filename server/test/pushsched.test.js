// R-04: one send per window, the last state always arrives, nothing left behind after a room closes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPushScheduler } from '../lib/pushsched.js';

function clock() {
  let t = 1000;
  const timers = new Map();
  let id = 0;
  return {
    now: () => t,
    setTimer: (fn, ms) => (timers.set(++id, { fn, at: t + ms }), id),
    clearTimer: (k) => timers.delete(k),
    advance(ms) {
      t += ms;
      for (const [k, x] of [...timers]) if (x.at <= t) (timers.delete(k), x.fn());
    },
    count: () => timers.size,
  };
}

test('leading edge: first change goes out at once, the burst after it is one send', () => {
  const c = clock();
  const sent = [];
  const room = { v: 0 };
  const p = createPushScheduler({ minMs: 60, now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer, send: (r) => sent.push(r.v) });
  room.v = 1;
  p.schedule(room);
  assert.deepEqual(sent, [1]);
  for (let i = 2; i <= 9; i++) {
    room.v = i;
    p.schedule(room);
    c.advance(5);
  }
  assert.deepEqual(sent, [1], 'inside the window nothing extra is sent');
  c.advance(60);
  assert.deepEqual(sent, [1, 9], 'one send carrying the latest state');
  assert.equal(c.count(), 0);
});

test('at most one send per window for a long stream of changes', () => {
  const c = clock();
  let n = 0;
  const p = createPushScheduler({ minMs: 60, now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer, send: () => n++ });
  const room = {};
  for (let ms = 0; ms < 6000; ms += 10) {
    p.schedule(room);
    c.advance(10);
  }
  assert.ok(n <= 6000 / 60 + 1, `sent ${n}`);
  assert.ok(n >= 6000 / 60 - 1, `sent ${n}`);
});

test('a closed room gets nothing more and leaves no timer behind', () => {
  const c = clock();
  const sent = [];
  let live = true;
  const p = createPushScheduler({ minMs: 60, now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer, send: () => sent.push(1), isLive: () => live });
  const room = {};
  p.schedule(room);
  p.schedule(room);
  assert.ok(p.pending(room));
  p.cancel(room);
  assert.equal(c.count(), 0);
  p.schedule(room); // still inside the window: scheduled again
  live = false; // closed before it fires
  c.advance(100);
  assert.equal(sent.length, 1);
});

test('minMs = 0 is the old behaviour: every change is sent', () => {
  let n = 0;
  const p = createPushScheduler({ minMs: 0, send: () => n++ });
  const room = {};
  for (let i = 0; i < 5; i++) p.schedule(room);
  assert.equal(n, 5);
});
