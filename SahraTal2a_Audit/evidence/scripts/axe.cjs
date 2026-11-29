// Accessibility scan (axe-core 4.10.2 from cdnjs, injected at test time only) + slow-network/CPU load timing.
const { chromium, devices } = require('playwright');
const { bot, sleep, until } = require('./bot.cjs');
const fs = require('fs');
const BASE = process.env.BASE || 'http://localhost:8799';
const AXE = 'https://cdnjs.cloudflare.com/ajax/libs/axe-core/4.10.2/axe.min.js';
const results = {};
async function scan(p, name) {
  await p.addScriptTag({ path: '/tmp/claude-0/-home-user-masr-party/2d796a31-6af6-5d03-bd84-6b7ccaae3b4e/scratchpad/axe-pkg/package/axe.min.js' });
  const r = await p.evaluate(async () => {
    const res = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa', 'best-practice'] } });
    return res.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, count: v.nodes.length, sample: v.nodes.slice(0, 2).map((n) => n.target.join(' ') + ' :: ' + (n.failureSummary || '').split('\n').slice(0, 2).join(' ')) }));
  });
  results[name] = r;
  console.log('##', name, r.map((v) => `${v.id}(${v.impact})x${v.count}`).join(', '));
}
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['Pixel 5'], locale: 'ar-EG' });
  const p = await ctx.newPage();
  await p.goto(BASE); await p.waitForTimeout(800);
  await scan(p, 'home-phone');
  // lobby + game as a joined player
  const h = bot(BASE); await h.open;
  const r = await h.req('room:create', { name: 'مضيف' });
  const x = bot(BASE); await x.open; await x.req('room:join', { code: r.code, name: 'بوت' });
  await p.goto(BASE + '/?join=' + r.code); await p.waitForTimeout(600);
  await scan(p, 'profile-join');
  await p.locator('input').first().fill('سارة'); await p.locator('button').last().click(); await p.waitForTimeout(1200);
  await scan(p, 'lobby-phone');
  h.emit('room:settings', { enabledGames: ['most-likely-to'] }); await sleep(200); h.emit('room:start');
  await until(() => h.snap.phase === 'briefing'); await p.waitForTimeout(1000);
  await scan(p, 'briefing-rules');
  h.emit('room:forceStart'); await until(() => h.snap.phase === 'playing', 8000); await p.waitForTimeout(1500);
  await scan(p, 'game-most-likely-vote');
  h.emit('room:skipRound'); await until(() => h.snap.phase === 'briefing'); await p.waitForTimeout(1200);
  await scan(p, 'results');
  await b.close();
  // performance: cold load on throttled network + 4x CPU (approximate mid/low Android on 4G)
  const perf = {};
  const b2 = await chromium.launch();
  for (const [label, net] of [['fast', null], ['slow4G', { latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 }], ['3G', { latency: 300, downloadThroughput: (750 * 1024) / 8, uploadThroughput: (250 * 1024) / 8 }]]) {
    const c = await b2.newContext({ ...devices['Moto G4'] });
    const pg = await c.newPage();
    const cdp = await c.newCDPSession(pg);
    await cdp.send('Network.enable');
    if (net) await cdp.send('Network.emulateNetworkConditions', { offline: false, ...net });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    let bytes = 0; pg.on('response', async (res) => { try { const l = Number(res.headers()['content-length'] || 0); bytes += l || (await res.body()).length; } catch {} });
    const t0 = Date.now();
    await pg.goto(BASE + (process.env.PERF_PATH || '/'), { waitUntil: 'load', timeout: 120000 });
    const loadMs = Date.now() - t0;
    await pg.getByText('افتح أوضة').first().waitFor({ timeout: 120000 });
    const interactiveMs = Date.now() - t0;
    const nav = await pg.evaluate(() => { const e = performance.getEntriesByType('navigation')[0]; const fcp = performance.getEntriesByName('first-contentful-paint')[0]; return { domContentLoaded: Math.round(e.domContentLoadedEventEnd), fcp: fcp ? Math.round(fcp.startTime) : null }; });
    perf[label] = { loadMs, primaryButtonVisibleMs: interactiveMs, ...nav, transferredKB: Math.round(bytes / 1024) };
    console.log('perf', label, JSON.stringify(perf[label]));
    await c.close();
  }
  await b2.close();
  fs.writeFileSync(`/home/user/masr-party/SahraTal2a_Audit/evidence/axe-and-perf-${process.env.TAG || 'local'}.json`, JSON.stringify({ axe: results, perf, axeVersion: '4.10.2 (npm registry tarball, sha1 verified)', note: 'Moto G4 emulation, CPU x4; Chromium only' }, null, 1));
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
