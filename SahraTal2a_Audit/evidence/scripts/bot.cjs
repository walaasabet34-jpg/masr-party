const WebSocket = require('ws');
function bot(base) {
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws');
  const c = { ws, snap: null, seq: 0, acks: new Map(), log: [] };
  ws.on('message', (d) => {
    const s = d.toString(); if (s === 'pong') return;
    const m = JSON.parse(s);
    if (typeof m.ack === 'number') return c.acks.get(m.ack)?.(m.a[0]);
    if (m.t === 'room:state') c.snap = m.a[0];
    c.log.push(m.t);
  });
  c.open = new Promise((r) => ws.on('open', r));
  c.req = (t, ...a) => new Promise((r) => { const id = ++c.seq; c.acks.set(id, r); ws.send(JSON.stringify({ t, a, id })); });
  c.emit = (t, ...a) => ws.send(JSON.stringify({ t, a }));
  return c;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(50); } throw new Error('timeout'); }
module.exports = { bot, sleep, until };
