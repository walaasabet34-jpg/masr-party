// R-05b: health reports live rooms (counts only); a restart tells open phones why the party ended.
// R-15: the server measures the round trip with its own timestamps (the phone only echoes).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

const PORT = 23000 + Math.floor(Math.random() * 500);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function client() {
  const ws = new WebSocket(`ws://localhost:${PORT}/ws`);
  const c = { ws, seq: 0, acks: new Map(), closed: null, pings: 0 };
  ws.on('message', (d) => {
    const s = d.toString();
    if (s === 'pong') return;
    const m = JSON.parse(s);
    if (typeof m.ack === 'number') return c.acks.get(m.ack)?.(m.a[0]);
    if (m.t === 'room:closed') c.closed = m.a[0];
    if (m.t === 'net:ping') {
      c.pings++;
      ws.send(JSON.stringify({ t: 'net:pong', a: m.a }));
    }
  });
  c.open = new Promise((r) => ws.on('open', r));
  c.req = (t, ...a) => new Promise((r) => { const id = ++c.seq; c.acks.set(id, r); ws.send(JSON.stringify({ t, a, id })); });
  return c;
}

test('health counts live rooms; SIGTERM sends server_update before exiting', async () => {
  const srv = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(PORT) }, stdio: 'pipe' });
  let exited = null;
  srv.on('exit', (code) => (exited = code));
  for (let i = 0; i < 50; i++) {
    try {
      await (await fetch(`http://localhost:${PORT}/api/health`)).json();
      break;
    } catch {
      await sleep(100);
    }
  }
  const h = client();
  await h.open;
  const r = await h.req('room:create', { name: 'سارة' });
  const p = client();
  await p.open;
  await p.req('room:join', { code: r.code, name: 'كريم' });
  await sleep(300);
  const health = await (await fetch(`http://localhost:${PORT}/api/health`)).json();
  assert.equal(health.activeRooms, 1);
  assert.equal(health.players, 2);
  assert.ok(!JSON.stringify(health).includes(r.code), 'no room codes in health');
  assert.ok(h.pings >= 1, 'the server pings on connect');

  srv.kill('SIGTERM');
  for (let i = 0; i < 60 && exited === null; i++) await sleep(100);
  assert.equal(h.closed, 'server_update');
  assert.equal(p.closed, 'server_update');
  assert.equal(exited, 0, 'clean exit within 6 s');
});
