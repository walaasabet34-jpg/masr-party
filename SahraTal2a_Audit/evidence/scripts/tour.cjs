// Tour: every game once, host = WS bot, 2 real browser phones + 1 bot. Screenshots: rules, play, results.
const { chromium, devices } = require('playwright');
const { bot, sleep, until } = require('./bot.cjs');
const fs = require('fs');
const BASE = process.env.BASE || 'http://localhost:8799';
const OUT = '/home/user/masr-party/SahraTal2a_Audit/evidence/screenshots/games/';
fs.mkdirSync(OUT, { recursive: true });
const worker = Number(process.argv[2] || 0), W = Number(process.argv[3] || 1);
async function joinPhone(b, dev, code, name) {
  const ctx = await b.newContext({ ...devices[dev], locale: 'ar-EG' });
  const p = await ctx.newPage();
  p._errs = [];
  p.on('pageerror', (e) => p._errs.push(e.message));
  p.on('console', (m) => m.type() === 'error' && p._errs.push(m.text()));
  await p.goto(BASE + '/?join=' + code);
  await p.locator('input').first().fill(name);
  await p.locator('button').last().click();
  await p.waitForTimeout(1200);
  return p;
}
(async () => {
  const info = await (await fetch(BASE + '/api/info')).json();
  const ids = info.games.map((g) => g.id).filter((_, i) => i % W === worker);
  const h = bot(BASE); await h.open;
  const r = await h.req('room:create', { name: 'مضيف', mode: 'medium' });
  const x = bot(BASE); await x.open; await x.req('room:join', { code: r.code, name: 'بوت' });
  const b = await chromium.launch();
  const p1 = await joinPhone(b, 'Pixel 5', r.code, 'سارة');
  const p2 = await joinPhone(b, 'iPhone SE', r.code, 'كريم');
  const report = [];
  for (const id of ids) {
    const row = { id, notes: [] };
    try {
      h.emit('room:lobby'); await sleep(300);
      const enabled = id === 'roulette' ? ['roulette', 'tap-race'] : [id];
      h.emit('room:settings', { enabledGames: enabled, totalRounds: 10 }); await sleep(300);
      h.emit('room:start');
      await until(() => h.snap?.phase === 'briefing');
      if (id === 'roulette') { // play tap-race first then roulette
        h.emit('room:forceStart'); await until(() => h.snap?.phase === 'playing'); h.emit('room:skipRound'); await until(() => h.snap?.phase === 'briefing');
      }
      row.next = h.snap.nextGameId;
      await sleep(1200);
      await p1.screenshot({ path: `${OUT}${id}-1-briefing-pixel5.png` });
      const brief = (await p1.innerText('body')).replace(/\s+/g, ' ');
      row.briefLen = brief.length;
      h.emit('room:forceStart');
      await until(() => h.snap?.phase === 'intro');
      await sleep(1500);
      await p2.screenshot({ path: `${OUT}${id}-2-intro-iphoneSE.png` });
      await until(() => h.snap?.phase === 'playing', 8000);
      const t0 = Date.now();
      await sleep(1800);
      await p1.screenshot({ path: `${OUT}${id}-3-play-pixel5.png` });
      await p2.screenshot({ path: `${OUT}${id}-3-play-iphoneSE.png` });
      // horizontal overflow check (RTL layout bugs)
      for (const [nm, p] of [['pixel5', p1], ['se', p2]]) {
        const ov = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        if (ov > 2) row.notes.push(`hscroll ${nm} +${ov}px`);
      }
      row.playText = (await p1.innerText('body')).replace(/\s+/g, ' ').slice(0, 300);
      await sleep(5000);
      await p1.screenshot({ path: `${OUT}${id}-4-play-later-pixel5.png` });
      // let short games end naturally (idle players), else skip
      try { await until(() => h.snap?.phase === 'briefing', 45000); row.ended = 'natural'; }
      catch { h.emit('room:skipRound'); await until(() => h.snap?.phase === 'briefing'); row.ended = 'skipped'; }
      row.ms = Date.now() - t0;
      row.headline = h.snap.lastResult?.headline;
      row.points = h.snap.lastResult?.points;
      await sleep(1200);
      await p1.screenshot({ path: `${OUT}${id}-5-results-pixel5.png` });
      await p2.screenshot({ path: `${OUT}${id}-5-results-iphoneSE.png` });
    } catch (e) { row.error = e.message; }
    row.errs = [...p1._errs, ...p2._errs]; p1._errs.length = 0; p2._errs.length = 0;
    report.push(row);
    console.log(JSON.stringify(row));
  }
  fs.writeFileSync(`/home/user/masr-party/SahraTal2a_Audit/evidence/tour-${worker}.json`, JSON.stringify(report, null, 1));
  await b.close(); process.exit(0);
})();
