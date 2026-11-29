// LOCAL ONLY load probe. Never point at the live site.
const { bot, sleep, until } = require('./bot.cjs');
const WebSocket = require('ws');
const BASE = 'http://localhost:8799';
const [ROOMS, PER] = [Number(process.argv[2]), Number(process.argv[3])];
const { execSync } = require('child_process');
const spid = execSync("pgrep -f 'server/index.js' | head -1").toString().trim();
const cpu = () => { const [u, s] = require('fs').readFileSync(`/proc/${spid}/stat`, 'utf8').split(' ').slice(13, 15).map(Number); return u + s; };
(async () => {
  const all = [];
  const hosts = [];
  for (let r = 0; r < ROOMS; r++) {
    const h = bot(BASE); await h.open; const c = await h.req('room:create', { name: 'H' }); h.code = c.code; hosts.push(h); all.push(h);
    for (let i = 1; i < PER; i++) { const b = bot(BASE); await b.open; await b.req('room:join', { code: c.code, name: 'P' + i }); all.push(b); }
  }
  // count bytes received
  let bytes = 0, msgs = 0;
  for (const b of all) b.ws.on('message', (d) => { bytes += d.length; msgs++; });
  for (const h of hosts) { h.emit('room:settings', { enabledGames: ['tap-frenzy'], totalRounds: 10 }); }
  await sleep(300);
  for (const h of hosts) h.emit('room:start');
  await sleep(300);
  for (const h of hosts) h.emit('room:forceStart');
  await until(() => hosts.every((h) => h.snap.phase === 'playing'), 10000);
  await until(() => hosts.every((h) => h.snap.game?.startAt), 5000);
  // latency probe
  const probe = new WebSocket(BASE.replace('http', 'ws') + '/ws'); await new Promise((r) => probe.on('open', r));
  const lat = []; probe.on('message', (d) => { if (d.toString() === 'pong') lat.push(Date.now() - probe._t); });
  const c0 = cpu(), b0 = bytes, m0 = msgs, t0 = Date.now();
  const timers = all.map((b) => setInterval(() => b.emit('game:input', { type: 'tap', payload: { n: 2 } }), 120));
  const pt = setInterval(() => { probe._t = Date.now(); probe.send('ping'); }, 200);
  await sleep(5500);
  timers.forEach(clearInterval); clearInterval(pt);
  const secs = (Date.now() - t0) / 1000, ticks = cpu() - c0;
  lat.sort((a, b) => a - b);
  const snap = JSON.stringify(hosts[0].snap).length;
  console.log(JSON.stringify({ rooms: ROOMS, playersPerRoom: PER, conns: all.length, inboundMsgsPerSec: Math.round(all.length / 0.12), outboundMsgsPerSec: Math.round((msgs - m0) / secs), outboundMBps: +((bytes - b0) / secs / 1e6).toFixed(2), snapshotBytes: snap, serverCpuPct: Math.round((ticks / 100) / secs * 100), pingP50: lat[Math.floor(lat.length * 0.5)], pingP95: lat[Math.floor(lat.length * 0.95)], pingMax: lat[lat.length - 1] }));
  process.exit(0);
})();
