// Above-the-fold check for time-critical controls across common phone sizes.
const { chromium } = require('playwright');
const { bot, sleep, until } = require('./bot.cjs');
const BASE = 'http://localhost:8799';
const SIZES = [[320, 568, 'iPhone SE 1st gen'], [360, 640, 'Android صغير شائع'], [375, 667, 'iPhone SE 2/3, 8'], [393, 851, 'Pixel 5']];
(async () => {
  const b = await chromium.launch();
  const out = [];
  for (const [w, hgt, label] of SIZES) {
    // musical chairs
    const h = bot(BASE); await h.open; const r = await h.req('room:create', { name: 'مضيف' });
    const x = bot(BASE); await x.open; await x.req('room:join', { code: r.code, name: 'بوت' });
    const p = await (await b.newContext({ viewport: { width: w, height: hgt }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ar-EG' })).newPage();
    await p.goto(BASE + '/?join=' + r.code); await p.waitForLoadState('networkidle');
    await p.locator('input').first().pressSequentially('سارة', { delay: 20 }); await p.locator('button').last().click(); await p.waitForTimeout(1000);
    h.emit('room:settings', { enabledGames: ['musical-chairs'] }); await sleep(200); h.emit('room:start'); await until(() => h.snap.phase === 'briefing'); h.emit('room:forceStart');
    await until(() => h.snap.phase === 'playing', 8000); await until(() => h.snap.game?.stage === 'grab', 20000); await p.waitForTimeout(300);
    const chairs = await p.$$eval('button', (bs) => bs.filter((bt) => bt.innerText.includes('🪑') || bt.querySelector('*')?.textContent?.includes('🪑')).map((bt) => { const r = bt.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom) }; }));
    const fullyVisible = chairs.filter((c) => c.bottom <= hgt).length;
    await p.screenshot({ path: `/home/user/masr-party/SahraTal2a_Audit/evidence/screenshots/fold-musical-chairs-${w}x${hgt}.png` });
    out.push({ game: 'musical-chairs (grab)', size: `${w}x${hgt}`, label, chairs: chairs.length, fullyVisible, firstChair: chairs[0] });
    h.emit('room:skipRound'); await sleep(300);
    // tap-race main button & imposter sizes: check horizontal overflow on several screens
    const ov = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    out[out.length - 1].hOverflow = ov;
    [h, x].forEach((c) => c.ws.close());
    // basra hand
    const h2 = bot(BASE); await h2.open; const r2 = await h2.req('room:create', { name: 'مضيف', format: 'boat' });
    const p2 = await (await b.newContext({ viewport: { width: w, height: hgt }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ar-EG' })).newPage();
    await p2.goto(BASE + '/?join=' + r2.code); await p2.waitForLoadState('networkidle');
    await p2.locator('input').first().pressSequentially('سارة', { delay: 20 }); await p2.locator('button').last().click(); await p2.waitForTimeout(800);
    h2.emit('room:start'); await until(() => h2.snap.phase === 'boat'); h2.emit('boat:act', { type: 'ready' });
    const rb = p2.locator('button', { hasText: 'أنا جاهز' }); await rb.last().click(); await until(() => h2.snap.boat?.stage === 'play', 8000); await p2.waitForTimeout(800);
    const handTop = await p2.evaluate(() => { const el = [...document.querySelectorAll('*')].find((e) => e.childElementCount < 3 && /^ورقك/.test(e.textContent.trim())); return el ? Math.round(el.getBoundingClientRect().top) : null; });
    await p2.screenshot({ path: `/home/user/masr-party/SahraTal2a_Audit/evidence/screenshots/fold-basra-${w}x${hgt}.png` });
    out.push({ game: 'basra (my hand header)', size: `${w}x${hgt}`, label, handHeaderTop: handTop, viewportH: hgt, handVisibleWithoutScroll: handTop !== null && handTop + 120 <= hgt });
    h2.ws.close();
  }
  console.log(JSON.stringify(out, null, 1));
  require('fs').writeFileSync('/home/user/masr-party/SahraTal2a_Audit/evidence/fold-check.json', JSON.stringify(out, null, 1));
  await b.close(); process.exit(0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
