// HTTP + WebSocket server. One process holds every room in memory.
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { WebSocketServer } from 'ws';
import { Room, META } from './room.js';
import { posthogLogger, shutdownPosthogLogs } from './posthog-logs.js';
import * as analytics from './analytics.js';
import { createRoomGuard } from './lib/guard.js';
import { createLimiter, clientKey, forwardedHops } from './lib/ratelimit.js';
import { createPushScheduler } from './lib/pushsched.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'client', 'dist');
const PORT = Number(process.env.PORT) || 8787;
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ';
const ROOM_IDLE_MS = 3 * 60 * 60 * 1000;

const rooms = new Map();
const conns = new Set();

function newCode() {
  for (let i = 0; i < 1000; i++) {
    const c = Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
    if (!rooms.has(c)) return c;
  }
  throw new Error('no codes left');
}

// ------------------------------------------------------------------ static files
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/api/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    // R-05: activeRooms/players tell whether a deploy now would cut a live party (counts only)
    const t = Date.now();
    const live = [...rooms.values()].filter((r) => [...conns].some((c) => c.room === r) || t - r.lastActive < 10 * 60 * 1000);
    const players = [...conns].filter((c) => c.room && c.role === 'player').length;
    return res.end(JSON.stringify({ ok: true, version: '0.3.0', cards: 'egyptian-basra', scoring: 'points', rooms: rooms.size, activeRooms: live.length, players, uptime: Math.round(process.uptime()) }));
  }
  if (url.pathname === '/api/info') {
    res.writeHead(200, { 'content-type': 'application/json' });
    // LAN addresses let a big screen opened on localhost print a QR that phones can reach.
    const lanUrls = Object.values(networkInterfaces())
      .flat()
      .filter((n) => n && n.family === 'IPv4' && !n.internal)
      .map((n) => `http://${n.address}:${PORT}`);
    return res.end(JSON.stringify({ games: META, lanUrls }));
  }
  let file = normalize(join(ROOT, decodeURIComponent(url.pathname)));
  if (!file.startsWith(ROOT)) return res.writeHead(403).end();
  try {
    const s = await stat(file);
    if (s.isDirectory()) file = join(file, 'index.html');
  } catch {
    file = join(ROOT, 'index.html');
  }
  try {
    const body = await readFile(file);
    const ext = extname(file);
    res.writeHead(200, { 'content-type': TYPES[ext] ?? 'application/octet-stream', 'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('ابني الواجهة الأول: npm run build');
  }
});

// ------------------------------------------------------------------ sockets
// R-23 (Origin check, approved new decision): a browser always sends Origin; only pages served by this
// same host (or ALLOWED_ORIGINS) may open the socket. Non-browser clients (tests, tools) send no Origin.
const ALLOWED_ORIGINS = new Set(String(process.env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean));
function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 512 * 1024, verifyClient: ({ req }) => originAllowed(req) });

// R-23: limits on looking rooms up (peek / join by code / attach display) and on creating rooms.
// Failed lookups cost 3, successful ones 0.2; a reconnect with its seat token is never charged, so a
// whole party behind one home Wi-Fi or carrier NAT can always get back in. RATE_LIMIT=off disables.
const LIMITS_ON = process.env.RATE_LIMIT !== 'off';
const RATE_LIMITED = { ok: false, error: 'rate_limited' };
const ipLookups = createLimiter({ capacity: 30, refillPerMin: 30 });
const connLookups = createLimiter({ capacity: 10, refillPerMin: 10 });
const ipCreates = createLimiter({ capacity: 10, refillPerMin: 10 });
const canLookup = (c) => !LIMITS_ON || (ipLookups.peek(c.ip, 3) && connLookups.peek(c, 1));
function chargeLookup(c, found) {
  if (!LIMITS_ON) return;
  if (found) ipLookups.take(c.ip, 0.2);
  else {
    ipLookups.take(c.ip, 3);
    connLookups.take(c, 1);
  }
}
const canCreate = (c) => !LIMITS_ON || ipCreates.take(c.ip, 1);
setInterval(() => [ipLookups, connLookups, ipCreates].forEach((l) => l.sweep()), 10 * 60 * 1000).unref();

function send(c, obj) {
  if (c.ws.readyState === 1) c.ws.send(JSON.stringify(obj));
}

// R-04: room state goes out at most once per PUSH_MIN_MS per room (leading edge: the first change after a
// quiet spell is sent at once; changes inside the window are coalesced into one send at its end). The
// snapshot is always built at send time, so serverNow (the clients' clock sync) is never stale.
// PUSH_MIN_MS=0 restores "send on every change".
const PUSH_MIN_MS = process.env.PUSH_MIN_MS === undefined ? 60 : Math.max(0, Number(process.env.PUSH_MIN_MS) || 0);

function push(room) {
  const now = Date.now();
  const v = room.version;
  for (const c of conns) if (c.room === room) send(c, { t: 'room:state', a: [room.snapshot(c, now)] });
  room.sentVersion = v; // only once every snapshot was built: a throw leaves it unsent and retried
}
const pusher = createPushScheduler({
  minMs: PUSH_MIN_MS,
  // deferred sends run from a timer, outside the request/tick guards: guard them too (ST-01)
  send: (room) => guard(room, 'push', () => push(room)),
  // a deferred send only goes out if the room still exists and actually changed since the last send
  isLive: (room) => rooms.get(room.code) === room && room.version !== room.sentVersion,
});
const schedulePush = (room) => pusher.schedule(room);

// a connection that just joined/created/attached gets its own snapshot right away
function pushTo(c) {
  if (c.room) send(c, { t: 'room:state', a: [c.room.snapshot(c, Date.now())] });
}

function dropRoom(room) {
  pusher.cancel(room);
  rooms.delete(room.code);
}

function closeRoom(room, reason) {
  analytics.roomClosed(room, reason);
  for (const c of conns) {
    if (c.room !== room) continue;
    send(c, { t: 'room:closed', a: [reason] });
    c.room = null;
  }
  dropRoom(room);
}

// ST-01: one failing room must not crash the process (every room lives in this process's memory)
const guard = createRoomGuard({
  log(label, room, e, n) {
    console.error(`room ${label} error`, room?.code, `(${n} in a row)`, e);
    posthogLogger.emit({ severityText: 'ERROR', body: 'room step failed', attributes: { step: label, consecutive: n, error_type: e instanceof Error ? e.name : 'unknown_error' } });
  },
  onGiveUp(room) {
    if (rooms.get(room.code) === room) closeRoom(room, 'server_error');
  },
});

// R-15: round-trip per connection, measured on the server (TCP-style smoothing). The phone only echoes the
// server's own timestamp, so it can't claim a number of its own. Old tabs that don't echo stay "unknown".
const PING_EVERY_MS = 5000;
function netPing(c) {
  if (c.pingTs) return; // previous one still out
  c.pingTs = Date.now();
  send(c, { t: 'net:ping', a: [c.pingTs] });
}
// An echo can be delayed (backgrounded tab, busy phone, or on purpose) but never sped up, so: samples
// over 3 s are dropped, the first one can't seed above 500 ms, the value used is capped at 400 ms
// (jitter at 150 ms), and "could they have seen it yet?" uses the lowest recent sample.
const RTT_CAP = 400;
const VAR_CAP = 150;
function netSample(c, ts) {
  if (typeof ts !== 'number' || ts !== c.pingTs) return;
  c.pingTs = null;
  const x = Date.now() - ts;
  if (x < 0 || x > 3000) return;
  if (c.rtt == null) {
    c.rtt = Math.min(x, 500);
    c.rttVar = c.rtt / 2;
  } else {
    c.rttVar = 0.75 * c.rttVar + 0.25 * Math.abs(x - c.rtt);
    c.rtt = 0.875 * c.rtt + 0.125 * x;
  }
  c.rttRecent = [...(c.rttRecent ?? []), x].slice(-6);
  // a reconnecting phone starts from its last estimate instead of "unknown"
  if (c.room && c.playerId) (c.room.netMemo ??= {})[c.playerId] = { rtt: c.rtt, rttVar: c.rttVar, rttMin: Math.min(...c.rttRecent) };
}
function netOf(c) {
  const memo = c.room?.netMemo?.[c.playerId];
  if (c.rtt == null && !memo) return null;
  const rtt = c.rtt ?? memo.rtt;
  const rttVar = c.rtt != null ? c.rttVar : memo.rttVar;
  const rttMin = c.rttRecent?.length ? Math.min(...c.rttRecent) : memo?.rttMin ?? rtt;
  return { rtt: Math.min(rtt, RTT_CAP), rttVar: Math.min(rttVar, VAR_CAP), rttMin: Math.min(rttMin, RTT_CAP), pushMs: PUSH_MIN_MS };
}

function wireChat(room) {
  if (!room.netRtts) room.netRtts = () => [...conns].filter((c) => c.room === room && c.role === 'player' && c.rtt != null).map((c) => c.rtt);
  if (room.onChat) return;
  room.onChat = (m) => {
    for (const c of conns) if (c.room === room) send(c, { t: 'chat:msg', a: [m] });
  };
}

function bind(c, room, role, playerId = null) {
  wireChat(room);
  if (c.room && c.room !== room && c.role === 'player') c.room.setConnected(c.playerId, false);
  c.room = room;
  c.role = role;
  c.playerId = playerId;
  if (playerId) room.setConnected(playerId, true);
  // full history for whoever (re)joins, sent right after the join reply (see the dispatcher);
  // the client merges by id, so nothing shows twice
  c.needsHistory = true;
  c.needsSnap = true;
}

const handlers = {
  'room:peek'(c, { code } = {}) {
    if (!canLookup(c)) return RATE_LIMITED;
    const r = rooms.get(String(code ?? '').toUpperCase());
    chargeLookup(c, !!r);
    if (!r) return { ok: false, error: 'room_not_found' };
    // R-23: no names before joining; colours and stickers don't identify anyone
    return { ok: true, code: r.code, format: r.settings.format, phase: r.phase, count: r.players.length, players: r.players.map((p) => ({ color: p.color, sticker: p.sticker })), locked: r.settings.locked };
  },
  'room:create'(c, info = {}) {
    if (!canCreate(c)) return RATE_LIMITED;
    const code = newCode();
    const room = new Room(code, info);
    rooms.set(code, room);
    const { player } = room.addPlayer(info, { asHost: true });
    bind(c, room, 'player', player.id);
    analytics.roomCreated(room, player.id, info);
    posthogLogger.emit({ severityText: 'INFO', body: 'party room created', attributes: { party_format: room.settings.format, host_surface: 'phone' } });
    return { ok: true, code, playerId: player.id, token: player.token };
  },
  'room:createDisplay'(c, info = {}) {
    if (!canCreate(c)) return RATE_LIMITED;
    const code = newCode();
    const room = new Room(code, info);
    room.displayToken = randomBytes(16).toString('hex');
    rooms.set(code, room);
    bind(c, room, 'display');
    analytics.roomCreated(room, null, info);
    posthogLogger.emit({ severityText: 'INFO', body: 'party room created', attributes: { party_format: room.settings.format, host_surface: 'display' } });
    return { ok: true, code, displayToken: room.displayToken };
  },
  'room:attachDisplay'(c, { code, displayToken } = {}) {
    if (!canLookup(c)) return RATE_LIMITED;
    const room = rooms.get(String(code ?? '').toUpperCase());
    const ok = !!room && !!displayToken && room.displayToken === displayToken;
    chargeLookup(c, ok);
    if (!room) return { ok: false, error: 'room_not_found' };
    if (!ok) return { ok: false, error: 'not_display' };
    bind(c, room, 'display');
    return { ok: true, code: room.code };
  },
  'room:join'(c, info = {}) {
    const room = rooms.get(String(info.code ?? '').toUpperCase());
    // a real reconnect (an existing seat with its own token) is never limited; anything else is a lookup
    const seat = room && typeof info.playerId === 'string' ? room.player(info.playerId) : null;
    const resuming = !!seat && typeof info.token === 'string' && seat.token === info.token;
    if (!resuming) {
      if (!canLookup(c)) return RATE_LIMITED;
      chargeLookup(c, !!room && !room.closed);
    }
    if (!room) return { ok: false, error: 'room_not_found' };
    if (room.closed) return { ok: false, error: 'room_not_found' };
    const seats = room.players.length;
    const r = room.addPlayer(info);
    if (r.error) return { ok: false, error: r.error };
    bind(c, room, 'player', r.player.id);
    // a reconnect/refresh re-takes the same seat: only a brand-new seat is a join
    if (room.players.length > seats) analytics.roomJoined(room, r.player, info);
    else analytics.remember(room, r.player.id, info);
    posthogLogger.emit({ severityText: 'INFO', body: 'party player joined', attributes: { party_format: room.settings.format, player_count: room.players.length } });
    return { ok: true, code: room.code, playerId: r.player.id, token: r.player.token };
  },
  'player:look'(c, info = {}) {
    const p = c.room?.player(c.playerId);
    if (!p) return;
    c.room.applyLook(p, info);
    c.room.touch();
  },
  'room:settings'(c, patch = {}) {
    c.room?.updateSettings(who(c), patch);
  },
  'room:start'(c) {
    c.room?.start(who(c), Date.now());
  },
  'player:ready'(c) {
    c.room?.playerReady(c.playerId);
  },
  'player:step'(c, step) {
    c.room?.setStep(c.playerId, step);
  },
  'game:input'(c, inp) {
    c.room?.input(c.playerId, inp, Date.now(), netOf(c));
  },
  'net:pong'(c, ts) {
    netSample(c, ts);
  },

  'mission:claim'(c) {
    const claim = c.room?.claimMission(c.playerId);
    if (claim) analytics.missionClaimed(c.room, claim);
  },
  'mission:answer'(c, id, yes, tap) {
    const answer = c.room?.answerClaim(c.playerId, id, !!yes);
    if (answer) analytics.missionAnswered(c.room, c.playerId, answer, tap);
  },
  'room:exclude'(c, id) {
    c.room?.exclude(who(c), id);
  },
  'room:kick'(c, id) {
    const room = c.room;
    const p = room?.kick(who(c), id);
    if (!p) return;
    analytics.playerExited(room, p, 'kicked');
    for (const x of conns) if (x.room === room && x.playerId === id) {
      send(x, { t: 'room:closed', a: ['kicked'] });
      x.room = null;
    }
  },
  'room:forceStart'(c) {
    c.room?.forceStart(who(c), Date.now());
  },
  'room:skipRound'(c) {
    c.room?.skipRound(who(c), Date.now());
  },
  'room:end'(c) {
    c.room?.end(who(c));
  },
  'room:lobby'(c) {
    c.room?.toLobby(who(c));
  },
  'room:playAgain'(c) {
    c.room?.playAgain(who(c), Date.now());
  },
  'chat:send'(c, { text, cid } = {}) {
    const room = c.room;
    const p = c.role === 'player' && room?.player(c.playerId);
    if (!p) return { ok: false, error: 'not_member' };
    return room.chat.send(p, text, cid);
  },
  'chat:history'(c, { after } = {}) {
    if (!c.room) return { ok: false, error: 'not_member' };
    return { ok: true, messages: c.room.chat.since(Number(after) || 0) };
  },
  'boat:act'(c, act) {
    c.room?.boatAction(who(c), act ?? {}, Date.now());
  },
  'room:leave'(c) {
    const room = c.room;
    if (!room) return;
    if (c.role === 'display') {
      // the big screen is the host: closing it ends the party for everyone
      closeRoom(room, 'host_left');
      return;
    }
    const leaving = room.player(c.playerId);
    room.leave(c.playerId);
    c.room = null;
    if (leaving) analytics.playerExited(room, leaving, 'left');
    if (room.closed) guard(room, 'close', () => closeRoom(room, room.closed));
    else guard(room, 'push', () => schedulePush(room));
  },
};
const who = (c) => (c.role === 'display' ? 'display' : c.playerId);

let hopsLogged = false;
wss.on('connection', (ws, req) => {
  const c = { ws, room: null, role: null, playerId: null, budget: 80, lastRefill: Date.now(), ip: clientKey(req), limitedAckAt: 0 };
  // one-time check of the proxy chain on the platform (a count only, never an address)
  if (!hopsLogged) {
    hopsLogged = true;
    console.log('x-forwarded-for hops on first connection:', forwardedHops(req));
  }
  conns.add(c);
  netPing(c);
  c.pingTimer = setInterval(() => {
    c.pingTs = null; // a lost echo must not block the next one
    netPing(c);
  }, PING_EVERY_MS);
  ws.on('message', (raw) => {
    const str = raw.toString();
    if (str === 'ping') return ws.send('pong');
    // simple flood guard: 80 messages, refilled at 40/s
    const now = Date.now();
    c.budget = Math.min(80, c.budget + ((now - c.lastRefill) / 1000) * 40);
    c.lastRefill = now;
    if (c.budget < 1) {
      // R-15c: a request that is dropped still gets an answer, so the phone doesn't wait 12 s for nothing
      if (now - c.limitedAckAt > 500 && str.includes('"id"')) {
        try {
          const id = JSON.parse(str)?.id;
          if (typeof id === 'number') {
            c.limitedAckAt = now;
            send(c, { ack: id, a: [RATE_LIMITED] });
          }
        } catch {}
      }
      return;
    }
    c.budget -= 1;
    let msg;
    try {
      msg = JSON.parse(str);
    } catch {
      return;
    }
    const h = handlers[msg?.t];
    if (!h) return;
    if (msg.t === 'net:pong') return h(c, ...(Array.isArray(msg.a) ? msg.a : [])); // no room bookkeeping for echoes
    const before = c.room;
    let result;
    try {
      result = h(c, ...(Array.isArray(msg.a) ? msg.a : []));
    } catch (e) {
      console.error('handler error', msg.t, e);
      posthogLogger.emit({ severityText: 'ERROR', body: 'websocket handler failed', attributes: { handler: msg.t, error_type: e instanceof Error ? e.name : 'unknown_error' } });
      result = { ok: false, error: 'server_error' };
    }
    if (typeof msg.id === 'number') send(c, { ack: msg.id, a: [result ?? { ok: true }] });
    if (c.needsSnap && c.room) {
      c.needsSnap = false;
      guard(c.room, 'push', () => pushTo(c));
    }
    if (c.needsHistory && c.room) {
      c.needsHistory = false;
      send(c, { t: 'chat:history', a: [c.room.chat.since(0)] });
    }
    for (const r of new Set([before, c.room])) if (r && rooms.has(r.code)) guard(r, 'observe', () => analytics.observe(r, msg.t));
    for (const r of new Set([before, c.room])) if (r && rooms.has(r.code) && r.version !== r.sentVersion) guard(r, 'push', () => schedulePush(r));
  });
  ws.on('close', () => {
    clearInterval(c.pingTimer);
    conns.delete(c);
    if (c.room && c.role === 'player') {
      const room = c.room;
      guard(room, 'disconnect', () => {
        room.setConnected(c.playerId, false);
        schedulePush(room);
      });
    }
  });
});

// ------------------------------------------------------------------ clock
setInterval(() => {
  const now = Date.now();
  for (const room of [...rooms.values()]) {
    if (room.closed) {
      guard(room, 'close', () => closeRoom(room, room.closed));
      dropRoom(room);
      continue;
    }
    if (now - room.lastActive > ROOM_IDLE_MS && ![...conns].some((c) => c.room === room)) {
      guard(room, 'idle', () => analytics.roomClosed(room, 'idle'));
      dropRoom(room);
      continue;
    }
    guard(room, 'tick', () => room.tick(now));
    guard(room, 'observe', () => analytics.observe(room, 'tick', now));
    if (room.version !== room.sentVersion) guard(room, 'push', () => schedulePush(room));
  }
}, 100);

// R-04: no more once-a-second full snapshots for away timers: snapshots carry awaySince and screens
// count the time themselves. Tabs still running the previous build only read awayFor, so while someone
// is away on the rules screen the room is refreshed every 5 s (instead of every second).
setInterval(() => {
  for (const room of rooms.values()) if (room.phase === 'briefing' && room.players.some((p) => !p.connected && !p.excluded)) room.touch();
}, 5000).unref();

server.listen(PORT, () => {
  console.log(`طلقة شغّالة على http://localhost:${PORT}`);
  posthogLogger.emit({ severityText: 'INFO', body: 'party server started', attributes: { port: PORT } });
});

// ST-01: last-resort logging. Room-level errors are already isolated by guard() above; a rejection is
// logged and the process keeps serving. An uncaught exception means state we can't trust: log it and exit
// so the platform restarts a clean process.
process.on('unhandledRejection', (e) => {
  console.error('unhandled rejection', e);
  posthogLogger.emit({ severityText: 'ERROR', body: 'unhandled rejection', attributes: { error_type: e instanceof Error ? e.name : 'unknown_error' } });
});
process.on('uncaughtException', (e) => {
  console.error('uncaught exception', e);
  posthogLogger.emit({ severityText: 'FATAL', body: 'uncaught exception', attributes: { error_type: e instanceof Error ? e.name : 'unknown_error' } });
  Promise.race([Promise.all([shutdownPosthogLogs(), analytics.shutdownAnalytics()]), new Promise((r) => setTimeout(r, 2000))]).finally(() => process.exit(1));
});

// R-05: on a deploy/restart, tell every open phone and screen why the party ended (instead of a
// generic "party gone"), give the sockets a moment to flush, then exit.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    for (const room of [...rooms.values()]) guard(room, 'close', () => closeRoom(room, 'server_update'));
    const until = Date.now() + 1500;
    while (Date.now() < until && [...conns].some((c) => c.ws.bufferedAmount > 0)) await new Promise((r) => setTimeout(r, 50));
    await Promise.race([Promise.all([shutdownPosthogLogs(), analytics.shutdownAnalytics()]), new Promise((r) => setTimeout(r, 3000))]);
    process.exit(0);
  });
}
