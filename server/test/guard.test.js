// ST-01: a failing room is isolated; other rooms keep running; a room that keeps failing is given up on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRoomGuard, MAX_ROOM_ERRORS } from '../lib/guard.js';

test('guard isolates one failing room from the others', () => {
  const logs = [];
  const gaveUp = [];
  const guard = createRoomGuard({ log: (label, room, e, n) => logs.push([label, room.code, n]), onGiveUp: (room) => gaveUp.push(room.code) });
  const bad = { code: 'BAD' };
  const good = { code: 'GOOD' };
  let goodTicks = 0;
  for (let i = 0; i < 5; i++) {
    assert.doesNotThrow(() => guard(bad, 'push', () => { throw new Error('view blew up'); }));
    guard(good, 'tick', () => goodTicks++);
  }
  assert.equal(goodTicks, 5);
  assert.equal(logs.length, 5);
  assert.deepEqual(gaveUp, ['BAD']); // gave up once after MAX_ROOM_ERRORS in a row, counter reset
  assert.equal(MAX_ROOM_ERRORS, 3);
});

test('guard resets the error streak after a success and returns the value', () => {
  const gaveUp = [];
  const guard = createRoomGuard({ onGiveUp: (room) => gaveUp.push(room.code) });
  const r = { code: 'R' };
  guard(r, 'x', () => { throw new Error('1'); });
  guard(r, 'x', () => { throw new Error('2'); });
  assert.equal(guard(r, 'x', () => 42), 42);
  guard(r, 'x', () => { throw new Error('3'); });
  guard(r, 'x', () => { throw new Error('4'); });
  assert.deepEqual(gaveUp, []);
});

test('a throwing onGiveUp is logged, not thrown', () => {
  const logs = [];
  const guard = createRoomGuard({ log: (label) => logs.push(label), onGiveUp: () => { throw new Error('close failed'); } });
  const r = { code: 'R' };
  for (let i = 0; i < 3; i++) assert.doesNotThrow(() => guard(r, 'tick', () => { throw new Error('t'); }));
  assert.ok(logs.includes('giveup'));
});
