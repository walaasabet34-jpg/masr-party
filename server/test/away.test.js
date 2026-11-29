// R-02 (offline player during the rules screen), R-02b (phone host hand-over) and QA-11 (idle players
// don't hold opt-in rounds open; points for players who stay idle are exactly the timeout result).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Room, BRIEF_AWAY_MS, HOST_AWAY_MS } from '../room.js';
import { getGame } from '../games/index.js';

const T0 = 1_000_000;
function party(n = 4, { display = true, games } = {}) {
  const r = new Room('AWAY');
  if (display) r.displayToken = 'tv';
  const ps = Array.from({ length: n }, (_, i) => r.addPlayer({ name: `p${i}` }, { asHost: !display && i === 0 }).player);
  if (games) r.updateSettings(display ? 'display' : ps[0].id, { enabledGames: games });
  r.start(display ? 'display' : ps[0].id, T0);
  return { r, ps, by: display ? 'display' : ps[0].id };
}
const toPlaying = (r, by, now) => {
  r.forceStart(by, now);
  r.tick(now + 4000); // intro -> playing
  assert.equal(r.phase, 'playing');
  return now + 4000;
};

test('R-02: an offline player stops blocking the rules screen after the grace, and comes back', () => {
  assert.equal(BRIEF_AWAY_MS, 20000);
  const { r, ps } = party(4);
  assert.equal(r.phase, 'briefing');
  r.setConnected(ps[3].id, false, T0);
  for (const p of ps.slice(0, 3)) r.playerReady(p.id);
  r.tick(T0 + 19000);
  assert.equal(r.phase, 'briefing', 'still waiting inside the grace');
  r.tick(T0 + 20000);
  assert.ok(r.player(ps[3].id).excluded);
  assert.equal(r.phase, 'intro', 'the round goes on without them');
  assert.ok(r.chat.since(0).some((m) => m.type === 'benched' && m.pid === ps[3].id));
  const before = r.player(ps[3].id).stats.points;
  // back during the round: seat, points and name kept; in again at the next rules screen
  r.addPlayer({ playerId: ps[3].id, token: ps[3].token });
  r.tick(T0 + 24000);
  assert.equal(r.player(ps[3].id).stats.points, before);
  r.skipRound('display', T0 + 25000);
  assert.equal(r.phase, 'briefing');
  assert.equal(r.player(ps[3].id).excluded, false);
});

test('R-02: reconnecting inside the grace cancels it; a short drop never benches anyone', () => {
  const { r, ps } = party(3);
  r.setConnected(ps[2].id, false, T0);
  r.tick(T0 + 10000);
  r.setConnected(ps[2].id, true, T0 + 10000);
  r.tick(T0 + 30000);
  assert.equal(r.player(ps[2].id).excluded, false);
  assert.equal(r.phase, 'briefing', 'they still have to press ready');
});

test('R-02: with fewer than 2 connected players the night waits instead of starting', () => {
  const { r, ps } = party(2);
  r.setConnected(ps[1].id, false, T0);
  r.playerReady(ps[0].id);
  r.tick(T0 + 25000);
  assert.ok(r.player(ps[1].id).excluded);
  assert.equal(r.phase, 'briefing');
});

test('R-02b: a phone host offline for 60 s hands the controls over; a big screen never does', () => {
  assert.equal(HOST_AWAY_MS, 60000);
  const { r, ps } = party(3, { display: false });
  r.setConnected(ps[0].id, false, T0);
  r.tick(T0 + 59000);
  assert.equal(r.hostId, ps[0].id);
  r.tick(T0 + 60000);
  assert.equal(r.hostId, ps[1].id);
  assert.ok(r.chat.since(0).some((m) => m.type === 'newHost' && m.pid === ps[1].id));
  // the old host comes back as a player; the seat and points are theirs
  assert.ok(r.addPlayer({ playerId: ps[0].id, token: ps[0].token }).player);
  assert.equal(r.hostId, ps[1].id);
  const tv = party(3);
  tv.r.setConnected(tv.ps[0].id, false, T0);
  tv.r.tick(T0 + 120000);
  assert.equal(tv.r.hostId, null);
});

test('QA-11: Simon Says ends once engaged players are out; points equal the timeout result', () => {
  const { r, ps, by } = party(3, { games: ['simon-says'] });
  let now = toPlaying(r, by, T0);
  const g = getGame('simon-says');
  const seq = r.game.state.seq;
  r.input(ps[0].id, { type: 'simon', payload: { len: 3, seq: seq.slice(0, 3) } }, now + 3000); // clears level 1
  r.input(ps[0].id, { type: 'simon', payload: { len: 4, seq: [9, 9, 9, 9] } }, now + 5000); // out
  r.input(ps[1].id, { type: 'simon', payload: { len: 3, seq: [9, 9, 9] } }, now + 4000); // out
  // ps[2] never plays
  r.tick(now + 15000);
  assert.equal(r.phase, 'playing', 'the idle player is still inside their 20 s');
  const expected = g.resolve(r.game.state, r.gameCtx(now + 20001)); // what the timer would give
  r.tick(now + 20001);
  assert.equal(r.phase, 'briefing', 'round closed ~20 s in, not at 55 s');
  assert.deepEqual(r.lastResult.earned, expected.points);
  assert.deepEqual(r.lastResult.winners, expected.winners);
});

test('QA-11: a race ends early only for players who stay idle; a slow player keeps their time', () => {
  const { r, ps, by } = party(3, { games: ['quick-math'] });
  let now = toPlaying(r, by, T0);
  r.tick(now); // sets startAt
  const answerAll = (id, t) => r.game.state.qs.forEach((q, i) => r.input(id, { type: 'answer', payload: { i, choice: q.answer } }, t + i * 500));
  answerAll(ps[0].id, now + 1000);
  // ps[1] answers one question every 15 s: slow but present
  r.input(ps[1].id, { type: 'answer', payload: { i: 0, choice: r.game.state.qs[0].answer } }, now + 1000);
  r.tick(now + 16000);
  r.input(ps[1].id, { type: 'answer', payload: { i: 1, choice: r.game.state.qs[1].answer } }, now + 16000);
  r.tick(now + 30000);
  assert.equal(r.phase, 'playing', 'the slow player is still engaged (last input 14 s ago)');
  // ps[1] stops too; once both idle ones pass 20 s with no input the race closes before its 35 s timer
  const expected = getGame('quick-math').resolve(r.game.state, r.gameCtx(now + 36500));
  r.tick(now + 36001);
  assert.equal(r.phase, 'briefing');
  assert.deepEqual(r.lastResult.earned, expected.points);
});

test('QA-11: games that did not opt in still wait for everyone', () => {
  const { r, ps, by } = party(3, { games: ['most-likely-to'] });
  const now = toPlaying(r, by, T0);
  r.input(ps[0].id, { type: 'vote', payload: ps[1].id }, now + 1000);
  r.input(ps[1].id, { type: 'vote', payload: ps[0].id }, now + 1000);
  r.tick(now + 24000);
  assert.equal(r.phase, 'playing');
});

test('QA-11: if nobody is done and everyone is idle, the timer decides as before', () => {
  const { r, by } = party(3, { games: ['colour-clash'] });
  const now = toPlaying(r, by, T0);
  r.tick(now);
  r.tick(now + 25000);
  assert.equal(r.phase, 'playing');
  r.tick(now + 32001); // 30 s game + 2 s grace
  assert.equal(r.phase, 'briefing');
});
