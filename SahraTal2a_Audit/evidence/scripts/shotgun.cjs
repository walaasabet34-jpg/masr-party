const { chromium, devices } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['Pixel 5'] });
  const p = await ctx.newPage();
  await p.goto('https://playshotgun.com/', { waitUntil: 'networkidle', timeout: 60000 });
  await p.waitForTimeout(2500);
  await p.screenshot({ path: '/home/user/masr-party/SahraTal2a_Audit/evidence/competitors/playshotgun-home-phone.png' });
  const txt = await p.innerText('body');
  console.log(txt.replace(/\n+/g, ' | ').slice(0, 6000));
  const links = await p.$$eval('a', as => as.map(a => a.href + ' ' + a.innerText.trim()).slice(0, 60));
  console.log('LINKS', links.join('\n'));
  await b.close();
})();
