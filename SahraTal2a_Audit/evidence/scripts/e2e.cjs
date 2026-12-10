// Full night E2E: big-screen display host + 4 phone browsers playing through the real UI ("monkey" players),
// with a mid-night page reload and a 10 s offline phone. LOCAL by default.
const { chromium, devices } = require('playwright');
const fs = require('fs');
const BASE = process.env.BASE || 'http://localhost:8799';
const TAG = process.env.TAG || 'local';
const ROUNDS_MAX_MIN = Number(process.env.MAXMIN || 12);
const OUT = `/home/user/masr-party/SahraTal2a_Audit/evidence/screenshots/e2e-${TAG}/`;
fs.mkdirSync(OUT, { recursive: true });
const log = [];
const L = (...a) => { const s = `[${new Date().toISOString().slice(11, 19)}] ` + a.join(' '); log.push(s); console.log(s); };
const NAMES = ['سارة', 'كريم', 'منة', 'عمرو'];
const DEVS = ['Pixel 5', 'iPhone SE', 'Galaxy S9+', 'iPhone 13'];
const SKIP = /القايمة|💬|🔕|🔔|✕|اخرج|سيب|خروج|رجوع|إنهاء|نهي|قفل/;
(async () => {
  const b = await chromium.launch();
  const dctx = await b.newContext({ viewport: { width: 1366, height: 768 }, locale: 'ar-EG' });
  const d = await dctx.newPage();
  const errs = [];
  const watch = (p, n) => { p.on('pageerror', (e) => errs.push(n + ': ' + e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(n + ': ' + m.text())); };
  watch(d, 'display');
  const t0 = Date.now();
  await d.goto(BASE);
  await d.getByText('يلا نبدأ الحفلة').first().click();
  await d.getByText('شاشة عرض بس').click();
  await d.waitForTimeout(1500);
  const code = (await d.innerText('body')).match(/([A-Z])\s+([A-Z])\s+([A-Z])\s+([A-Z])/).slice(1).join('');
  L('room', code, 'display ready in', Date.now() - t0, 'ms');
  const phones = [];
  for (let i = 0; i < 4; i++) {
    const ctx = await b.newContext({ ...devices[DEVS[i]], locale: 'ar-EG' });
    const p = await ctx.newPage();
    watch(p, NAMES[i]);
    p._ctx = ctx;
    p._name = NAMES[i];
    const tj = Date.now();
    await p.goto(`${BASE}/?join=${code}&utm_source=host&utm_medium=qr`);
    await p.waitForLoadState('networkidle');
    for (let k = 0; k < 5; k++) { await p.locator('input').first().fill(''); await p.locator('input').first().pressSequentially(NAMES[i], { delay: 30 }); if (await p.locator('button').last().isEnabled()) break; await p.waitForTimeout(500); }
    await p.locator('button').last().click();
    await p.waitForTimeout(1000);
    L('joined', NAMES[i], DEVS[i], Date.now() - tj, 'ms');
    phones.push(p);
  }
  await d.waitForTimeout(800);
  await d.screenshot({ path: OUT + '01-display-lobby-4players.png' });
  await phones[1].screenshot({ path: OUT + '02-phone-lobby-iphoneSE.png' });
  try {
    await phones[0].locator('button', { hasText: '💬' }).first().click({ timeout: 3000 });
    await phones[0].waitForTimeout(500);
    await phones[0].screenshot({ path: OUT + '03-phone-chat-open.png' });
    const ta = phones[0].locator('textarea:visible, input:visible').last();
    await ta.fill('يلا بينا 😂');
    await ta.press('Enter');
    await phones[0].waitForTimeout(800);
    await d.screenshot({ path: OUT + '04-display-after-chat.png' });
    L('chat: display shows message =', (await d.innerText('body')).includes('يلا بينا'));
    await phones[0].locator('button', { hasText: '💬' }).first().click({ timeout: 2000, force: true }).catch(() => {}); await phones[0].waitForTimeout(400); L('chat closed =', !(await phones[0].getByText('شات الأوضة').isVisible().catch(() => false)));
  } catch (e) { L('chat step failed', e.message.split('\n')[0]); }
  await d.getByText('سهرة سريعة').click();
  await d.waitForTimeout(400);
  const startBtn = d.locator('button', { hasText: /نبدأ|ابدأ/ }).last();
  L('start button text:', (await startBtn.innerText()).replace(/\s+/g, ' '));
  const tStart = Date.now();
  const bb = await startBtn.boundingBox(); await d.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); await d.mouse.down(); await d.waitForTimeout(2000); await d.mouse.up(); await d.waitForTimeout(800); L('after long-press:', (await d.innerText('body')).replace(/\s+/g, ' ').slice(0, 160));
  let round = 0, shots = 0, firstPlayAt = null, reloaded = false, offlined = false;
  const deadline = Date.now() + ROUNDS_MAX_MIN * 60 * 1000;
  const monkey = async (p) => {
    try {
      if (await p.getByText('شات الأوضة').isVisible().catch(() => false)) await p.locator('button', { hasText: '💬' }).first().click({ timeout: 800, force: true }).catch(() => {});
      const inputs = p.locator('input:visible:not([placeholder*="رسالة"]), textarea:visible:not([placeholder*="رسالة"])');
      if (await inputs.count()) {
        const inp = inputs.first();
        const im = (await inp.getAttribute('inputmode')) || (await inp.getAttribute('type')) || '';
        const val = /numeric|decimal|number|tel/.test(im) ? String(Math.floor(Math.random() * 40)) : ['فول بالزيت الحار', 'الحماة جت', 'هههه'][Math.floor(Math.random() * 3)];
        await inp.fill(val, { timeout: 500 });
        await inp.press('Enter').catch(() => {});
      }
      const btns = await p.$$('button:not([disabled])');
      const ok = [];
      for (const bt of btns) {
        const t = ((await bt.innerText().catch(() => '')) || '').trim();
        const al = (await bt.getAttribute('aria-label')) || '';
        if (SKIP.test(t + al)) continue;
        if (await bt.isVisible().catch(() => false)) ok.push(bt);
      }
      if (ok.length) await ok[Math.floor(Math.random() * ok.length)].click({ timeout: 600, force: true }).catch(() => {});
      const cv = p.locator('canvas:visible');
      if (await cv.count()) {
        const bb = await cv.first().boundingBox();
        if (bb) { await p.mouse.move(bb.x + 20, bb.y + 20); await p.mouse.down(); await p.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2, { steps: 5 }); await p.mouse.up(); }
      }
    } catch {}
  };
  while (Date.now() < deadline) {
    const body = (await d.innerText('body').catch(() => '')).replace(/\s+/g, ' ');
    const m = body.match(/الجولة\s*(\d+)/);
    const r = m ? Number(m[1]) : round;
    if (r !== round) { round = r; L('display shows round', r); await d.screenshot({ path: OUT + `10-display-round${r}.png` }); }
    if (!firstPlayAt && /الجولة\s*1/.test(body)) { firstPlayAt = Date.now(); L('start tap -> round-1 screen', firstPlayAt - tStart, 'ms'); }
    if (/البطل/.test(body) && round >= 5) { L('night ended detected'); break; }
    await Promise.all(phones.map(monkey));
    if (round === 2 && !reloaded) {
      reloaded = true; L('RELOAD', phones[2]._name);
      const tr = Date.now(); await phones[2].reload(); await phones[2].waitForTimeout(2500);
      L('after reload: room code visible =', (await phones[2].innerText('body')).includes(code), Date.now() - tr, 'ms');
      await phones[2].screenshot({ path: OUT + '20-after-reload.png' });
    }
    if (round === 3 && !offlined) {
      offlined = true; L('OFFLINE 10s', phones[3]._name);
      await phones[3]._ctx.setOffline(true); await phones[3].waitForTimeout(4000);
      await phones[3].screenshot({ path: OUT + '21-offline-banner.png' });
      await d.screenshot({ path: OUT + '22-display-while-phone-offline.png' });
      await phones[3].waitForTimeout(6000); await phones[3]._ctx.setOffline(false); await phones[3].waitForTimeout(4000);
      await phones[3].screenshot({ path: OUT + '23-after-back-online.png' }); L('back online');
    }
    if (shots++ % 15 === 0) await phones[0].screenshot({ path: OUT + `30-phone-${String(shots).padStart(3, '0')}.png` });
    await d.waitForTimeout(300);
  }
  await d.waitForTimeout(2500);
  await d.screenshot({ path: OUT + '90-display-end.png' });
  for (let i = 0; i < 4; i++) await phones[i].screenshot({ path: OUT + `91-phone-end-${i}.png` });
  L('end-screen text (display):', (await d.innerText('body')).replace(/\s+/g, ' ').slice(0, 700));
  L('end-screen text (phone):', (await phones[0].innerText('body')).replace(/\s+/g, ' ').slice(0, 700));
  L('night total ms', Date.now() - tStart);
  L('errors', JSON.stringify(errs.slice(0, 20)));
  fs.writeFileSync(OUT + 'log.txt', log.join('\n'));
  await b.close(); process.exit(0);
})().catch((e) => { L('FATAL', e.stack); fs.writeFileSync(OUT + 'log.txt', log.join('\n')); process.exit(1); });
