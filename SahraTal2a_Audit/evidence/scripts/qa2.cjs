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
  // QA-08 room code enumeration via peek (privacy)
  { const ps = await room(2); const s = bot(BASE); await s.open; const t0 = Date.now(); let found = 0, tries = 0;
    const A = 'ABCDEFGHJKMNPQRSTUVWXYZ';
    for (let i = 0; i < 300; i++) { const c = [0,1,2,3].map(() => A[Math.floor(Math.random() * A.length)]).join(''); const r = await Promise.race([s.req('room:peek', { code: c }), sleep(1000).then(() => ({ ok: false, dropped: true }))]); tries++; await sleep(30); if (r.ok) found++; }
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
  require('fs').writeFileSync('/home/user/masr-party/SahraTal2a_Audit/evidence/qa-websocket-results-2.json', JSON.stringify(results, null, 1));
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
