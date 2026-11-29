// List resources a guest downloads on the invite link (live), with encoded (on-the-wire) sizes.
const { chromium, devices } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['Pixel 5'] });
  const p = await ctx.newPage();
  const cdp = await ctx.newCDPSession(p);
  await cdp.send('Network.enable');
  const rows = new Map();
  cdp.on('Network.responseReceived', (e) => rows.set(e.requestId, { url: e.response.url, type: e.type }));
  cdp.on('Network.loadingFinished', (e) => { const r = rows.get(e.requestId); if (r) r.kb = Math.round(e.encodedDataLength / 1024); });
  await p.goto((process.env.BASE || 'https://masr-party.onrender.com') + '/?join=ZZZZ', { waitUntil: 'networkidle' });
  await p.waitForTimeout(1500);
  const list = [...rows.values()].filter((r) => r.kb !== undefined).sort((a, b) => b.kb - a.kb);
  let total = 0; for (const r of list) total += r.kb;
  for (const r of list.slice(0, 15)) console.log(String(r.kb).padStart(5), 'KB', r.type, r.url.replace(/^https?:\/\/[^/]+/, '').slice(0, 90));
  console.log('TOTAL on-the-wire KB:', total, 'requests:', list.length);
  await b.close();
})();
