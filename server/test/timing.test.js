// R-15: honest players keep their own measured time on any network; a forged time can't go below the
// network allowance; arrival-timed games stop penalising slow networks; tap flooding is capped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getGame } from '../games/index.js';
import { timedReaction, minusNetwork, FRENZY_MAX_RATE } from '../games/reflex.js';
import { rng } from '../lib/util.js';

const PUSH = 60;
const NETS = [
  { rtt: 50, rttVar: 10 },
  { rtt: 250, rttVar: 40 },
  { rtt: 400, rttVar: 90 },
].map((n) => ({ ...n, rttMin: n.rtt, pushMs: PUSH }));

test('honest reactions are recorded exactly as measured on the phone, whatever the network', () => {
  for (const net of NETS)
    for (const rt of [120, 180, 260, 450]) {
      // the server hears the tap after: push delay (up to PUSH) + the round trip + the reaction itself
      for (const push of [0, 30, PUSH]) {
        const sinceSignal = push + net.rtt + rt;
        assert.equal(timedReaction(rt, sinceSignal, sinceSignal + 40, net), rt, `rtt ${net.rtt} rt ${rt} push ${push}`);
      }
    }
});

test('a forged 0 ms is lifted to the network allowance, never below 100 ms', () => {
  for (const net of NETS) {
    const sinceSignal = 30 + net.rtt + 400; // a 400 ms real reaction
    const got = timedReaction(0, sinceSignal, sinceSignal, net);
    const margin = net.rtt + 2 * net.rttVar + PUSH + 50;
    assert.ok(got >= Math.max(100, sinceSignal - margin), `${got}`);
    assert.ok(got >= 100);
  }
  assert.equal(timedReaction(0, 2000, 2000, null), 1300, 'unknown network: 700 ms allowance');
});

test('pressed-before-the-signal stays a foul; a missing number falls back to server time', () => {
  assert.equal(timedReaction(-1, 500, 500, NETS[1]), -1);
  assert.equal(timedReaction('x', 500, 520, NETS[1]), 520);
});

test('tap race end to end: same real reaction, different networks, same result; the cheat no longer wins with 0', () => {
  const g = getGame('tap-race');
  const players = [{ id: 'near', name: 'a' }, { id: 'far', name: 'b' }, { id: 'cheat', name: 'c' }];
  let now = 1000;
  let s = g.setup({ rng, players, now });
  const ctx = (net) => ({ rng, players, now, net });
  s = g.onTick(s, ctx());
  now = s.goAt + 40; // first tick after the scheduled signal
  s = g.onTick(s, ctx());
  assert.ok(s.goFired);
  const fired = now;
  now = fired + 30 + 50 + 200;
  s = g.onInput(s, 'near', { type: 'tap', payload: 200 }, ctx(NETS[0]));
  now = fired + 30 + 400 + 200;
  s = g.onInput(s, 'far', { type: 'tap', payload: 200 }, ctx(NETS[2]));
  now = fired + 30 + 250 + 260; // a slightly slower real reaction, claims 0
  s = g.onInput(s, 'cheat', { type: 'tap', payload: 0 }, ctx(NETS[1]));
  assert.equal(s.taps.near, 200);
  assert.equal(s.taps.far, 200);
  assert.ok(s.taps.cheat >= 100, `cheat recorded ${s.taps.cheat}`);
});

test('stop at 10: two players stopping at the same real moment get the same time on different networks', () => {
  const g = getGame('stop-at-ten');
  const players = [{ id: 'near', name: 'a' }, { id: 'far', name: 'b' }];
  let now = 5000;
  let s = g.setup({ rng, players, now });
  s = g.onTick(s, { rng, players, now });
  const start = s.startAt;
  // both see the start push + one-way delay late and press 10.000 s after *they* saw it
  for (const [id, net] of [['near', NETS[0]], ['far', NETS[2]]]) {
    now = start + 30 + net.rtt / 2 + 10000 + net.rtt / 2;
    s = g.onInput(s, id, { type: 'stop' }, { rng, players, now, net });
  }
  assert.ok(Math.abs(s.stops.near - s.stops.far) <= PUSH, `near ${s.stops.near} far ${s.stops.far}`);
  assert.equal(minusNetwork(10300, null), 10300, 'unknown network: unchanged');
});

test('don\'t let go: a release that arrived before the phone could show «سيب!» is early', () => {
  const g = getGame('dont-let-go');
  const players = [{ id: 'a', name: 'a' }, { id: 'b', name: 'b' }];
  let now = 0;
  let s = g.setup({ rng, players, now });
  const c = (net) => ({ rng, players, now, net });
  s = g.onTick(s, c());
  for (const p of players) s = g.onInput(s, p.id, { type: 'hold' }, c());
  s = g.onTick(s, c()); // everyone holding -> hold stage
  now = s.goAt;
  s = g.onTick(s, c());
  assert.equal(s.stage, 'go');
  now = s.firedAt + 60; // 60 ms after the signal on a 400 ms network: impossible to have seen it
  s = g.onInput(s, 'a', { type: 'release' }, c(NETS[2]));
  assert.equal(s.out.a, 'early');
  now = s.firedAt + 30 + 400 + 250;
  s = g.onInput(s, 'b', { type: 'release' }, c(NETS[2]));
  assert.ok(Math.abs(s.releaseMs.b - 250) <= PUSH, `b ${s.releaseMs.b}`);
});

test('tap frenzy: no more than the human ceiling however fast the messages come', () => {
  const g = getGame('tap-frenzy');
  const players = [{ id: 'bot', name: 'a' }];
  let now = 0;
  let s = g.setup({ rng, players, now });
  s = g.onTick(s, { rng, players, now });
  for (let ms = 0; ms <= 6000; ms += 25) {
    now = ms;
    s = g.onInput(s, 'bot', { type: 'tap', payload: { n: 8 } }, { rng, players, now });
  }
  assert.ok(s.counts.bot <= Math.ceil(6 * FRENZY_MAX_RATE) + 8, `${s.counts.bot}`);
  // an honest player at 10 taps/s is never cut
  let h = g.setup({ rng, players, now: 0 });
  h = g.onTick(h, { rng, players, now: 0 });
  for (let ms = 120; ms <= 6000; ms += 120) h = g.onInput(h, 'bot', { type: 'tap', payload: { n: 1 } }, { rng, players, now: ms });
  assert.equal(h.counts.bot, 50);
});

test('don\'t let go: an inflated round trip (late echo) never turns an honest release into "early"', () => {
  const g = getGame('dont-let-go');
  const players = [{ id: 'a', name: 'a' }, { id: 'b', name: 'b' }];
  let now = 0;
  let s = g.setup({ rng, players, now });
  const c = (net) => ({ rng, players, now, net });
  s = g.onTick(s, c());
  for (const p of players) s = g.onInput(s, p.id, { type: 'hold' }, c());
  s = g.onTick(s, c());
  now = s.goAt;
  s = g.onTick(s, c());
  // smoothed estimate stuck high (400) from a slow first echo, but recent echoes were 80 ms
  now = s.firedAt + 150;
  s = g.onInput(s, 'a', { type: 'release' }, c({ rtt: 400, rttVar: 20, rttMin: 80, pushMs: PUSH }));
  assert.equal(s.out.a, undefined, 'not early');
  assert.ok(s.releaseMs.a >= 0);
});
