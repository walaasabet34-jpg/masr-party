// R-23 + R-15c over real sockets: peek hides names, lookups are limited, real reconnects never are,
// foreign origins are refused and a dropped request still gets an answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

const PORT = 22000 + Math.floor(Math.random() * 500);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function client(headers = {}) {
  const ws = new WebSocket(`ws://localhost:${PORT}/ws`, { headers });
  const c = { ws, seq: 0, acks: new Map() };
  ws.on('message', (d) => {
    const s = d.toString();
    if (s === 'pong') return;
    const m = JSON.parse(s);
    if (typeof m.ack === 'number') c.acks.get(m.ack)?.(m.a[0]);
  });
  c.open = new Promise((res, rej) => {
    ws.on('open', res);
    ws.on('error', rej);
    ws.on('unexpected-response', (_, r) => rej(new Error('http ' + r.statusCode)));
  });
  c.req = (t, ...a) => new Promise((r) => { const id = ++c.seq; c.acks.set(id, r); ws.send(JSON.stringify({ t, a, id })); });
  return c;
}

test('privacy and limits', async (t) => {
  const srv = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(PORT) }, stdio: 'pipe' });
  t.after(() => srv.kill());
  for (let i = 0; i < 50; i++) {
    try {
      const h = client();
      await h.open;
      h.ws.close();
      break;
    } catch {
      await sleep(100);
    }
  }

  const host = client();
  await host.open;
  const room = await host.req('room:create', { name: 'سارة' });
  assert.ok(room.ok);

  // locally there is no proxy, so the rightmost X-Forwarded-For entry plays the client address:
  // each subtest gets its own "IP" so their budgets don't leak into each other
  const ip = (n) => ({ 'x-forwarded-for': `6.6.6.6, 10.0.0.${n}` });

  await t.test('peek shows how many and their stickers, never names', async () => {
    const g = client(ip(1));
    await g.open;
    const p = await g.req('room:peek', { code: room.code });
    assert.equal(p.ok, true);
    assert.equal(p.count, 1);
    assert.equal(p.players.length, 1);
    assert.equal(p.players[0].name, undefined);
    assert.ok(p.players[0].sticker && p.players[0].color);
    assert.ok(!JSON.stringify(p).includes('سارة'));
    g.ws.close();
  });

  await t.test('a socket guessing codes is stopped after 10 misses', async () => {
    const g = client(ip(2));
    await g.open;
    const answers = [];
    for (let i = 0; i < 12; i++) answers.push((await g.req('room:peek', { code: 'QQQ' + 'ABCDEFGHJKMN'[i] })).error);
    assert.deepEqual(answers.slice(0, 10), Array(10).fill('room_not_found'));
    assert.deepEqual(answers.slice(10), ['rate_limited', 'rate_limited']);
    g.ws.close();
  });

  await t.test('a real reconnect is never limited, a forged one is', async () => {
    const p1 = client(ip(3));
    await p1.open;
    const seat = await p1.req('room:join', { code: room.code, name: 'كريم' });
    assert.ok(seat.ok);
    p1.ws.close();
    // exhaust this IP's lookups from a fresh socket… (IP bucket: 30, misses cost 3)
    const g = client(ip(3));
    await g.open;
    let limited = false;
    for (let i = 0; i < 40 && !limited; i++) {
      const s = await g.req('room:peek', { code: 'ZZZ' + 'ABCDEFGHJKMNPQRSTUVWXYZ'[i % 23] });
      limited = s.error === 'rate_limited';
      if (i % 9 === 8) { g.ws.close(); Object.assign(g, client(ip(3))); await g.open; } // new sockets, same IP
    }
    assert.ok(limited, 'the IP should be limited by now');
    const back = client(ip(3));
    await back.open;
    const again = await back.req('room:join', { code: room.code, playerId: seat.playerId, token: seat.token });
    assert.equal(again.ok, true, 'reconnect with the real seat token must pass');
    const forged = await back.req('room:join', { code: room.code, playerId: seat.playerId, token: 'x'.repeat(32) });
    assert.equal(forged.error, 'rate_limited', 'a wrong token is a lookup and is limited');
    back.ws.close();
    g.ws.close();
  });

  await t.test('a page from another site cannot open the socket; same host can', async () => {
    const evil = client({ origin: 'https://evil.example' });
    await assert.rejects(evil.open, /http 40[13]/);
    const same = client({ origin: `http://localhost:${PORT}` });
    await same.open;
    same.ws.close();
  });

  await t.test('flooding still gets an answer instead of silence', async () => {
    const f = client(ip(4));
    await f.open;
    const many = [];
    for (let i = 0; i < 120; i++) many.push(Promise.race([f.req('chat:history', {}), sleep(3000).then(() => 'timeout')]));
    const got = await Promise.all(many);
    assert.ok(got.some((x) => x?.error === 'rate_limited'), 'some requests answered rate_limited');
    f.ws.close();
  });

  host.ws.close();
});
