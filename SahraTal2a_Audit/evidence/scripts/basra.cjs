// Basra probe: bot host + one real phone. Screens: rules, table, after one play each.
const { chromium, devices } = require('playwright');
const { bot, sleep, until } = require('./bot.cjs');
const OUT = '/home/user/masr-party/SahraTal2a_Audit/evidence/screenshots/basra/';
require('fs').mkdirSync(OUT, { recursive: true });
(async () => {
  const h = bot('http://localhost:8799'); await h.open;
  const r = await h.req('room:create', { name: 'مضيف', format: 'boat' });
  const b = await chromium.launch();
  const p = await (await b.newContext({ ...devices['iPhone SE'], locale: 'ar-EG' })).newPage();
  await p.goto('http://localhost:8799/?join=' + r.code); await p.waitForLoadState('networkidle');
  await p.locator('input').first().pressSequentially('سارة', { delay: 30 }); await p.locator('button').last().click(); await p.waitForTimeout(1200);
  await p.screenshot({ path: OUT + '01-lobby.png' });
  h.emit('room:start'); await until(() => h.snap.phase === 'boat'); await p.waitForTimeout(1200);
  await p.screenshot({ path: OUT + '02-rules.png' });
  console.log('RULES:', (await p.innerText('body')).replace(/\s+/g, ' ').slice(0, 700));
  h.emit('boat:act', { type: 'ready' });
  const rb = p.locator('button', { hasText: /جاهز|يلا|فهمت/ });
  if (await rb.count()) await rb.last().click();
  await until(() => h.snap.boat?.stage === 'play', 10000);
  await p.waitForTimeout(1000);
  await p.screenshot({ path: OUT + '03-table.png' });
  // bot plays if its turn, then phone taps first card and confirm
  for (let k = 0; k < 4; k++) {
    const v = h.snap.boat;
    if (v.turn === h.snap.me) { h.emit('boat:act', { type: 'play', card: v.myHand[0], move: v.move }); await sleep(800); }
    else {
      const cards = p.locator('button:has-text("♠"), button:has-text("♥"), button:has-text("♦"), button:has-text("♣")');
      const n = await cards.count();
      if (n) { await cards.first().click(); await p.waitForTimeout(600); await p.screenshot({ path: OUT + `04-select-${k}.png` }); const c = p.locator('button', { hasText: /العب|نزّل|اكنس|لمّ|تأكيد|خد/ }); if (await c.count()) await c.last().click(); }
      await p.waitForTimeout(1000);
    }
  }
  await p.screenshot({ path: OUT + '05-after-plays.png' }); await p.screenshot({ path: OUT + '06-fullpage.png', fullPage: true }); console.log('scrollH', await p.evaluate(() => document.documentElement.scrollHeight), 'viewH', await p.evaluate(() => innerHeight)); const imgs = await p.$$eval('button img, button [style*=basra], button', (bs) => bs.filter(b => b.getBoundingClientRect().top > innerHeight).length); console.log('buttons below fold', imgs);
  console.log('TABLE:', (await p.innerText('body')).replace(/\s+/g, ' ').slice(0, 500));
  console.log('server stage', h.snap.boat.stage, 'move', h.snap.boat.move, 'captured', JSON.stringify(h.snap.boat.captured));
  await b.close(); process.exit(0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
