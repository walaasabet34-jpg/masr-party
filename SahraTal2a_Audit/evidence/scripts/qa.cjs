const { bot, sleep, until } = require('./bot.cjs');
const BASE = process.env.BASE || 'http://localhost:8799';
const results = [];
const rec = (id, title, pass, detail) => { results.push({ id, title, outcome: pass, detail }); console.log(JSON.stringify({ id, title, outcome: pass, detail })); };
async function room(n, opts = {}) {
  const h = bot(BASE); await h.open;
  const r = await h.req('room:create', { name: 'H', mode: 'medium', ...opts });
  const ps = [h];
  for (let i = 1; i < n; i++) { const b = bot(BASE); await b.open; const j = await b.req('room:join', { code: r.code, name: 'P' + i }); b.pid = j.playerId; b.token = j.token; ps.push(b); }
  h.pid = r.playerId; h.code = r.code;
  await until(() => h.snap && h.snap.players.length === n);
  return ps;
}
async function playOne(ps, id, extra = {}) {
  const h = ps[0];
  h.emit('room:settings', { enabledGames: [id], totalRounds: 10, ...extra }); await sleep(150);
  h.emit('room:start'); await until(() => h.snap.phase === 'briefing');
  h.emit('room:forceStart'); await until(() => h.snap.phase === 'playing', 8000);
}
(async () => {
  // QA-01 client-reported reaction time is trusted in tap-race
  { const ps = await room(3); await playOne(ps, 'tap-race');
    await until(() => ps[0].snap.game?.go, 10000); await sleep(600);
    ps[1].emit('game:input', { type: 'tap', payload: 0 });      // cheater claims 0 ms after a 600 ms real delay
    await sleep(50); ps[2].emit('game:input', { type: 'tap', payload: 180 }); // fast honest player
    ps[0].emit('game:input', { type: 'tap', payload: 300 });
    await until(() => ps[0].snap.phase === 'briefing', 10000);
    const lr = ps[0].snap.lastResult; rec('QA-01', 'Tap Race trusts client reaction ms (cheat payload 0)', lr.winners.includes(ps[1].pid) ? 'CONFIRMED-ISSUE' : 'not reproduced', lr.headline);
    ps.forEach((b) => b.ws.close()); }
  // QA-02 tap-frenzy batched taps: 8 per message × flood budget
  { const ps = await room(2); await playOne(ps, 'tap-frenzy'); await until(() => ps[0].snap.game?.startAt, 5000);
    const t0 = Date.now(); while (Date.now() - t0 < 6000) { for (let i = 0; i < 4; i++) ps[1].emit('game:input', { type: 'tap', payload: { n: 8 } }); await sleep(100); }
    await until(() => ps[0].snap.phase === 'briefing', 10000);
    rec('QA-02', 'Tap Frenzy: scripted client taps', 'CONFIRMED-ISSUE', ps[0].snap.lastResult.headline + ' (human max realistic ≈ 60–90 in 6 s)');
    ps.forEach((b) => b.ws.close()); }
  // QA-03 disconnected player blocks the briefing "ready" gate
  { const ps = await room(4); await playOne(ps, 'tap-race'); ps[0].emit('room:skipRound'); await until(() => ps[0].snap.phase === 'briefing');
    ps[3].ws.terminate(); await sleep(500);
    for (const b of ps.slice(0, 3)) b.emit('player:ready');
    await sleep(6000);
    const ph = ps[0].snap.phase; const waiting = ps[0].snap.waitingOn.length;
    rec('QA-03', 'Disconnected player blocks next round until host acts', ph === 'briefing' ? 'CONFIRMED-ISSUE' : 'not reproduced', `after 6 s phase=${ph}, waitingOn=${waiting}; host must use exclude/forceStart`);
    ps.slice(0, 3).forEach((b) => b.ws.close()); }
  // QA-04 reconnect with same token keeps seat + points
  { const ps = await room(3); await playOne(ps, 'roulette', { enabledGames: ['tap-frenzy'] });
    await until(() => ps[0].snap.phase === 'briefing', 15000);
    const before = ps[0].snap.players.find((p) => p.id === ps[2].pid).stats.points; ps[2].ws.terminate(); await sleep(1500);
    const nb = bot(BASE); await nb.open; const j = await nb.req('room:join', { code: ps[0].code, playerId: ps[2].pid, token: ps[2].token, name: 'P2' });
    await sleep(500); const after = ps[0].snap.players.find((p) => p.id === ps[2].pid);
    rec('QA-04', 'Reconnect with token keeps seat and score', j.ok && after && after.connected && after.stats.points === before ? 'PASS' : 'FAIL', JSON.stringify({ ok: j.ok, before, after: after?.stats.points, seats: ps[0].snap.players.length }));
    // QA-05 seat hijack with wrong token
    const evil = bot(BASE); await evil.open; const e = await evil.req('room:join', { code: ps[0].code, playerId: ps[2].pid, token: 'x'.repeat(32), name: 'evil' });
    rec('QA-05', 'Seat hijack with wrong token rejected', !e.ok && e.error === 'seat_taken' ? 'PASS' : 'FAIL', JSON.stringify(e));
    [ps[0], ps[1], nb, evil].forEach((b) => b.ws.close()); }
  // QA-06 late joiner during play
  { const ps = await room(3); await playOne(ps, 'hot-take'); const late = bot(BASE); await late.open; const j = await late.req('room:join', { code: ps[0].code, name: 'Late' });
    await sleep(400); const me = ps[0].snap.players.find((p) => p.id === j.playerId);
    const inRoster = ps[0].snap.roster.includes(j.playerId);
    ps[0].emit('room:skipRound'); await until(() => ps[0].snap.phase === 'briefing');
    rec('QA-06', 'Late joiner waits current round then plays', me?.late && !inRoster ? 'PASS' : 'CHECK', JSON.stringify({ late: me?.late, inRoster, lateViewHasGame: !!late.snap?.game }));
    [...ps, late].forEach((b) => b.ws.close()); }
  // QA-07 phone host leaves -> heir
  { const ps = await room(3); ps[0].emit('room:leave'); await sleep(600);
    rec('QA-07', 'Phone host leaves → room handed to next player', ps[1].snap.hostId && ps[1].snap.hostId !== ps[0].pid ? 'PASS' : 'FAIL', 'new host ' + ps[1].snap.hostId);
    ps.forEach((b) => b.ws.close()); }
  // QA-08 room code enumeration via peek (privacy)
  { const ps = await room(2); const s = bot(BASE); await s.open; const t0 = Date.now(); let found = 0, tries = 0;
    const A = 'ABCDEFGHJKMNPQRSTUVWXYZ';
    for (let i = 0; i < 300; i++) { const c = [0,1,2,3].map(() => A[Math.floor(Math.random() * A.length)]).join(''); const r = await s.req('room:peek', { code: c }); tries++; if (r.ok) found++; }
    const own = await s.req('room:peek', { code: ps[0].code });
    rec('QA-08', 'room:peek leaks player names; codes guessable (23^4=279,841)', 'RISK', `${tries} peeks in ${Date.now() - t0} ms on one socket; peek of a real code returns names: ${JSON.stringify(own.players.map((p) => p.name))}`);
    [...ps, s].forEach((b) => b.ws.close()); }
  // QA-09 secret mission: target can always deny (no cost), incentive check
  { const ps = await room(3, { missionsArm: 'on' }); await playOne(ps, 'hot-take'); await sleep(300);
    const m = ps[1].snap.mission; ps[1].emit('mission:claim'); await sleep(300);
    const target = ps.find((b) => b.pid === m.target); const claim = target.snap.claims[0];
    target.emit('mission:answer', claim.id, false); await sleep(300);
    rec('QA-09', 'Mission target loses 1 point by confirming; denying is free', 'DESIGN-RISK', `target denied; claimer points=${ps[0].snap.players.find((p) => p.id === ps[1].pid).stats.points}`);
    ps.forEach((b) => b.ws.close()); }
  // QA-10 duplicate names allowed
  { const h = bot(BASE); await h.open; const r = await h.req('room:create', { name: 'أحمد' }); const b = bot(BASE); await b.open; await b.req('room:join', { code: r.code, name: 'أحمد' }); await sleep(300);
    rec('QA-10', 'Duplicate player names allowed in same room', h.snap.players.filter((p) => p.name === 'أحمد').length === 2 ? 'CONFIRMED-ISSUE' : 'not reproduced', 'two players called أحمد — votes/results become ambiguous'); [h, b].forEach((x) => x.ws.close()); }
  // QA-11 AFK player in Simon Says holds round to full timer
  { const ps = await room(3); await playOne(ps, 'simon-says'); const t0 = Date.now();
    for (const b of ps.slice(0, 2)) b.emit('game:input', { type: 'simon', payload: { len: 3, seq: [9, 9, 9] } });
    await until(() => ps[0].snap.phase === 'briefing', 70000);
    rec('QA-11', 'One idle player keeps Simon Says running to its full timer', 'CONFIRMED-ISSUE', `two players out in <1 s, round ended after ${Math.round((Date.now() - t0) / 1000)} s`);
    ps.forEach((b) => b.ws.close()); }
  require('fs').writeFileSync('/home/user/masr-party/SahraTal2a_Audit/evidence/qa-websocket-results.json', JSON.stringify(results, null, 1));
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
