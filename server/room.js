// A party room: the server owns state, randomness, timers and scoring.
import { randomBytes } from 'node:crypto';
import { GAMES, getGame, META } from './games/index.js';
import { rng, shuffle, cleanText, normalize, toArabicDigits } from './lib/util.js';
import { MISSIONS } from './content/missions.js';
import { Chat } from './chat.js';
import { createBoat, boatTick, boatAct, boatView, boatAwards, BOAT_MAX } from './egyptian.js';

export const PARTY_MAX = 20;
const INTRO_MS = 3500;
const ROUND_OPTIONS = [5, 10, 15, 20, 30, 0];
// «سهرة سريعة» (5 rounds) opens with one of these: quick to explain, fun on the first try
export const QUICK_ROUNDS = 5;
export const QUICK_OPENERS = ['emoji-riddle', 'hot-potato', 'true-or-false', 'number-rush', 'most-likely-to'];
export const COLORS = ['magenta', 'lime', 'cyan', 'orange', 'violet', 'yellow', 'mint', 'pink', 'blue', 'red'];

const token = () => randomBytes(16).toString('hex');
const pid = () => 'p' + randomBytes(5).toString('hex');
export const MISSION_ARMS = ['on', 'optional'];
// Phase 1 switches (0 / 'off' = the old behaviour). Read once at start.
const envMs = (k, d) => (process.env[k] === undefined ? d : Math.max(0, Number(process.env[k]) || 0));
// R-02: a player offline this long during the rules screen stops holding up the next round
export const BRIEF_AWAY_MS = envMs('BRIEF_AWAY_MS', 20000);
// R-02b: a phone host offline this long hands the controls to the longest-connected player
export const HOST_AWAY_MS = envMs('HOST_AWAY_MS', 60000);
// QA-11: opt-in games end early once every engaged player is done (idle players don't hold the round)
export const AFK_END = process.env.AFK_END !== 'off';
// offline this long = not engaged (same grace as startGame's roster)
const AWAY_GRACE_MS = 20000;

export class Room {
  constructor(code, { mode = 'medium', format = 'party', missionsArm = null } = {}) {
    this.code = code;
    this.createdAt = Date.now();
    this.lastActive = Date.now();
    this.hostId = null; // player id of a phone host
    this.displayToken = null; // big-screen host
    this.settings = {
      mode: ['lite', 'medium', 'hardcore'].includes(mode) ? mode : 'medium',
      format: format === 'boat' ? 'boat' : 'party',
      enabledGames: [],
      totalRounds: 10,
      missions: missionsArm === 'on',
      // secret-missions experiment: which default this host got from their invite link
      // ('on' = start enabled, 'optional' = start off but shown). null = not in the experiment.
      missionsArm: MISSION_ARMS.includes(missionsArm) ? missionsArm : null,
      locked: false,
    };
    this.players = [];
    this.kicked = new Set();
    this.phase = 'lobby';
    this.round = 0;
    this.game = null; // { id, state, roster }
    this.nextGameId = null;
    this.fallbackNote = null;
    this.phaseEndsAt = null;
    this.lastResult = null;
    this.ready = [];
    this.steps = {};
    this.missions = {};
    this.claims = [];
    this.seen = new Set();
    this.recent = [];
    this.history = [];
    this.awards = null;
    this.boat = null;
    this.closed = null;
    this.version = 0;
    this.chat = new Chat((m) => this.onChat?.(m));
  }

  // ------------------------------------------------------------ helpers
  touch() {
    this.version++;
    this.lastActive = Date.now();
  }
  player(id) {
    return this.players.find((p) => p.id === id);
  }
  active() {
    return this.players.filter((p) => !p.excluded && !p.late);
  }
  isHost(id) {
    return !!id && id === this.hostId;
  }

  maxPlayers() {
    return this.settings.format === 'boat' ? BOAT_MAX : PARTY_MAX;
  }

  // ------------------------------------------------------------ joining
  addPlayer(info, { asHost = false } = {}) {
    const existing = info.playerId && this.player(info.playerId);
    if (existing) {
      if (existing.token !== info.token) return { error: 'seat_taken' };
      existing.connected = true;
      existing.awaySince = null;
      if (existing.excluded && this.phase !== 'playing') existing.excluded = false;
      this.applyLook(existing, info);
      this.touch();
      return { player: existing };
    }
    if (info.token && this.kicked.has(info.token)) return { error: 'kicked' };
    if (this.settings.locked) return { error: 'room_locked' };
    if (this.players.length >= this.maxPlayers()) return { error: 'room_full' };
    const p = {
      id: pid(),
      token: token(),
      name: 'لاعب',
      color: COLORS[this.players.length % COLORS.length],
      sticker: '🐙',
      connected: true,
      awaySince: null,
      excluded: false,
      late: this.phase === 'boat' || this.phase === 'playing' || this.phase === 'intro',
      joinedAt: Date.now(),
      stats: { points: 0, rouletteHits: 0, reflexWins: 0, wins: 0, missionsDone: 0 },
    };
    this.applyLook(p, info);
    this.players.push(p);
    this.chat.system('join', p);
    if (asHost) this.hostId = p.id;
    if (this.settings.missions && this.phase !== 'lobby') this.assignMission(p.id);
    this.touch();
    return { player: p };
  }

  applyLook(p, info) {
    const name = cleanText(info.name, 16);
    if (name) p.name = this.uniqueName(name, p.id);
    else if (p.name === 'لاعب') p.name = this.uniqueName(p.name, p.id);
    if (COLORS.includes(info.color)) p.color = info.color;
    if (typeof info.sticker === 'string' && [...info.sticker].length <= 3) p.sticker = info.sticker;
  }

  // QA-10: two players never share a name in one room. Names are compared after Arabic folding
  // (أ/ا، ة/ه، تشكيل); names that fold to nothing (emoji, other scripts) are compared as typed.
  // A clash gets a number: «أحمد ٢»، «أحمد ٣»… The name saved on the phone is untouched.
  uniqueName(name, selfId) {
    const key = (s) => normalize(s) || String(s).trim().toLowerCase();
    const taken = new Set(this.players.filter((x) => x.id !== selfId).map((x) => key(x.name)));
    if (!taken.has(key(name))) return name;
    for (let n = 2; n < 100; n++) {
      const suffix = ` ${toArabicDigits(n)}`;
      const candidate = name.slice(0, 16 - suffix.length).trim() + suffix;
      if (!taken.has(key(candidate))) return candidate;
    }
    return name;
  }

  setConnected(id, on, now = Date.now()) {
    const p = this.player(id);
    if (!p) return;
    p.connected = on;
    p.awaySince = on ? null : now;
    if (on && p.awayAnnounced) {
      p.awayAnnounced = false;
      this.chat.system('back', p);
    }
    this.touch();
  }

  leave(id) {
    const p = this.player(id);
    if (!p) return;
    const wasHost = this.isHost(id);
    // a phone host hands the room to the player who has been connected the longest;
    // the party only closes when nobody connected is left to take over
    const heir = wasHost && !this.displayToken ? this.players.find((x) => x.id !== id && x.connected && !x.excluded) : null;
    if (wasHost && !this.displayToken && !heir) {
      this.closed = 'host_left';
      return;
    }
    this.players = this.players.filter((x) => x.id !== id);
    this.dropFromRound(id);
    this.ready = this.ready.filter((x) => x !== id);
    delete this.missions[id];
    this.claims = this.claims.filter((c) => c.from !== id && c.target !== id);
    this.chat.system('left', p);
    if (wasHost) this.hostId = heir ? heir.id : null;
    if (heir) this.chat.system('newHost', heir);
    this.touch();
  }

  // ------------------------------------------------------------ host commands
  updateSettings(by, patch) {
    if (!this.canControl(by)) return;
    const s = this.settings;
    if (patch.mode && ['lite', 'medium', 'hardcore'].includes(patch.mode) && this.phase === 'lobby') s.mode = patch.mode;
    if (Array.isArray(patch.enabledGames)) {
      const ids = patch.enabledGames.filter((id) => getGame(id));
      if (!ids.length || ids.some((id) => id !== 'roulette')) s.enabledGames = ids.length === GAMES.length ? [] : ids;
    }
    if (ROUND_OPTIONS.includes(patch.totalRounds) && (patch.totalRounds === 0 || patch.totalRounds > this.round)) s.totalRounds = patch.totalRounds;
    if (typeof patch.missions === 'boolean' && this.phase === 'lobby') s.missions = patch.missions;
    if (typeof patch.locked === 'boolean') s.locked = patch.locked;
    if (patch.format && this.phase === 'lobby' && ['party', 'boat'].includes(patch.format)) {
      s.format = patch.format;
    }
    this.touch();
  }

  canControl(by) {
    return by === 'display' || this.isHost(by);
  }

  // a player who is gone stops counting in the running round, so it never waits on them
  dropFromRound(id) {
    if (this.game) this.game = { ...this.game, roster: this.game.roster.filter((p) => p.id !== id) };
  }

  kick(by, id) {
    if (!this.canControl(by) || id === this.hostId) return;
    const p = this.player(id);
    if (!p) return;
    this.kicked.add(p.token);
    this.players = this.players.filter((x) => x.id !== id);
    this.dropFromRound(id);
    this.chat.system('kicked', p);
    this.ready = this.ready.filter((x) => x !== id);
    this.touch();
    return p;
  }

  exclude(by, id) {
    if (!this.canControl(by)) return;
    const p = this.player(id);
    if (!p || p.connected) return;
    p.excluded = true;
    this.touch();
  }

  // ------------------------------------------------------------ flow
  start(by, now) {
    if (!this.canControl(by) || this.phase !== 'lobby') return;
    const n = this.players.filter((p) => p.connected).length;
    if (n < 2) return;
    for (const p of this.players) {
      p.late = false;
      p.excluded = !p.connected;
    }
    if (this.settings.format === 'boat') {
      if (![2, 4].includes(n)) return;
      this.boat = createBoat(this.active(), rng);
      this.phase = 'boat';
      this.touch();
      return;
    }
    this.round = 0;
    this.lastResult = null;
    this.history = [];
    if (this.settings.missions) for (const p of this.players) this.assignMission(p.id);
    this.pickNext();
    this.enterBriefing(now);
  }

  enabledIds() {
    const s = this.settings.enabledGames;
    return s.length ? s : GAMES.map((g) => g.id);
  }

  pickNext() {
    const n = Math.max(2, this.active().filter((p) => p.connected).length);
    const enabled = this.enabledIds().map(getGame);
    let pool = enabled.filter((g) => g.minPlayers <= n);
    this.fallbackNote = null;
    if (!pool.length) {
      pool = GAMES.filter((g) => g.minPlayers <= n && g.id !== 'roulette');
      const need = Math.min(...enabled.map((g) => g.minPlayers));
      this.fallbackNote = { need, games: enabled.slice(0, 3).map((g) => g.name) };
    }
    let cand = pool.filter((g) => !this.recent.slice(-3).includes(g.id));
    if (this.round === 0) cand = cand.filter((g) => g.id !== 'roulette');
    if (!cand.length) cand = pool;
    // quick night: the first round comes from the easy openers the host allowed and the room can play
    if (this.round === 0 && this.settings.totalRounds === QUICK_ROUNDS && !this.fallbackNote) {
      const easy = cand.filter((g) => QUICK_OPENERS.includes(g.id));
      if (easy.length) cand = easy;
    }
    const total = cand.reduce((a, g) => a + (g.weight ?? 1), 0);
    let x = rng() * total;
    let pick = cand[cand.length - 1];
    for (const g of cand) {
      x -= g.weight ?? 1;
      if (x <= 0) {
        pick = g;
        break;
      }
    }
    this.nextGameId = pick.id;
    if (this.fallbackNote) this.fallbackNote.game = pick.name;
  }

  enterBriefing(now) {
    this.phase = 'briefing';
    this.phaseEndsAt = null;
    this.ready = [];
    this.steps = {};
    for (const p of this.players) {
      p.late = false;
      if (p.excluded && p.connected) p.excluded = false;
    }
    this.touch();
  }

  isFinal() {
    return this.settings.totalRounds > 0 && this.round >= this.settings.totalRounds;
  }

  playerReady(id) {
    if (this.phase !== 'briefing' || this.ready.includes(id)) return;
    const p = this.player(id);
    if (!p) return;
    this.ready.push(id);
    this.steps[id] = 'ready';
    this.touch();
  }

  setStep(id, step) {
    if (this.phase !== 'briefing' || !['results', 'rules', 'check'].includes(step)) return;
    if (this.steps[id] === step) return;
    this.steps[id] = step;
    this.touch();
  }

  waitingOn() {
    const people = this.players.filter((p) => !p.excluded);
    return people.filter((p) => !this.ready.includes(p.id));
  }

  forceStart(by, now) {
    if (!this.canControl(by)) return;
    if (this.phase === 'briefing') {
      this.advanceFromBriefing(now);
    }
  }

  advanceFromBriefing(now) {
    if (this.isFinal()) return this.endNight();
    if (this.active().filter((p) => p.connected).length < 2) return;
    this.phase = 'intro';
    this.phaseEndsAt = now + INTRO_MS;
    this.game = null;
    this.touch();
  }

  startGame(now) {
    const g = getGame(this.nextGameId);
    const roster = this.active().filter((p) => p.connected || !p.awaySince || now - p.awaySince < 20000);
    if (roster.length < g.minPlayers) {
      this.enterBriefing(now);
      if (this.active().filter((p) => p.connected).length >= 2) this.pickNext();
      return;
    }
    const players = roster.map((p) => ({ id: p.id, name: p.name }));
    const ctx = { rng, players, mode: this.settings.mode, seen: this.seen, now };
    this.game = { id: g.id, roster: players, state: g.setup(ctx), startedAt: now, lastInputAt: {} };
    this.round += 1;
    this.recent.push(g.id);
    this.phase = 'playing';
    this.phaseEndsAt = now + g.durationMs;
    this.touch();
  }

  gameCtx(now) {
    return { rng, players: this.game.roster, mode: this.settings.mode, seen: this.seen, now };
  }

  // net: the server's own round-trip estimate for this player's socket ({ rtt, rttVar, pushMs } or null)
  input(id, inp, now, net = null) {
    if (this.phase !== 'playing' || !this.game || !this.game.roster.some((p) => p.id === id)) return;
    if (!inp || typeof inp.type !== 'string') return;
    // QA-11: any input counts as being present, even one the game then ignores
    this.game.lastInputAt[id] = now;
    const g = getGame(this.game.id);
    const next = g.onInput(this.game.state, id, inp, { ...this.gameCtx(now), net });
    if (next !== this.game.state) {
      this.game.state = next;
      this.touch();
    }
  }

  tick(now) {
    this.handOverHost(now);
    for (const p of this.players) {
      if (!p.connected && !p.awayAnnounced && p.awaySince && now - p.awaySince > 8000) {
        p.awayAnnounced = true;
        this.chat.system('away', p);
      }
    }
    if (this.phase === 'intro' && now >= this.phaseEndsAt) this.startGame(now);
    else if (this.phase === 'playing') {
      const g = getGame(this.game.id);
      const ctx = this.gameCtx(now);
      if (g.onTick) {
        const n = g.onTick(this.game.state, ctx);
        if (n !== this.game.state) {
          this.game.state = n;
          this.touch();
        }
      }
      if (g.isComplete(this.game.state, this.completionCtx(g, ctx, now)) || now >= this.phaseEndsAt + 2000) this.finishGame(now);
    } else if (this.phase === 'briefing') {
      this.benchAway(now);
      if (this.players.some((p) => !p.excluded) && !this.waitingOn().length) this.advanceFromBriefing(now);
    } else if (this.phase === 'boat' && this.boat) {
      const n = boatTick(this.boat, this.boatCtx(now));
      if (n !== this.boat) {
        this.boat = n;
        this.touch();
      }
    }
  }

  // QA-11: for games that opt in (afkMs + isDone), a player who is not done AND idle (offline past the
  // grace, or no input for afkMs) no longer holds the round open. Finished players stay in the check.
  // resolve() still gets the full roster, so a player who stays idle scores exactly the timeout result.
  completionCtx(g, ctx, now) {
    if (!AFK_END || !g.afkMs || !g.isDone || !this.game) return ctx;
    const last = this.game.lastInputAt;
    const idle = (id) => {
      const p = this.player(id);
      if (!p) return true;
      const present = p.connected || (p.awaySince && now - p.awaySince < AWAY_GRACE_MS);
      return !present || now - (last[id] ?? this.game.startedAt) >= g.afkMs;
    };
    const keep = ctx.players.filter((rp) => g.isDone(this.game.state, rp.id) || !idle(rp.id));
    // never judge an empty room: if nobody is done or active, the timer decides as before
    return keep.length && keep.length < ctx.players.length ? { ...ctx, players: keep } : ctx;
  }

  // R-02: during the rules screen, a player offline for BRIEF_AWAY_MS sits this round out instead of
  // blocking it. They are back in automatically when they reconnect (addPlayer / enterBriefing).
  benchAway(now) {
    if (!BRIEF_AWAY_MS) return;
    let changed = false;
    for (const p of this.players) {
      if (p.connected || p.excluded || !p.awaySince || now - p.awaySince < BRIEF_AWAY_MS) continue;
      p.excluded = true;
      this.ready = this.ready.filter((x) => x !== p.id);
      this.chat.system('benched', p);
      changed = true;
    }
    if (changed) this.touch();
  }

  // R-02b: a phone host offline for HOST_AWAY_MS hands the controls to the longest-connected player,
  // so the party can still skip, end or start. A big-screen room keeps its screen as host.
  handOverHost(now) {
    if (!HOST_AWAY_MS || this.displayToken || !this.hostId || this.phase === 'ended') return;
    const h = this.player(this.hostId);
    if (!h || h.connected || !h.awaySince || now - h.awaySince < HOST_AWAY_MS) return;
    const heir = this.players.find((x) => x.id !== h.id && x.connected && !x.excluded);
    if (!heir) return;
    this.hostId = heir.id;
    this.chat.system('newHost', heir);
    this.touch();
  }

  finishGame(now, skipped = false) {
    if (this.phase !== 'playing' || !this.game) return;
    const g = getGame(this.game.id);
    const ctx = this.gameCtx(now);
    const res = skipped ? { headline: 'الجولة اتلغت. مفيش تغيير في النقط.', winners: [], losers: [], points: {}, table: { layout: 'list', rows: [] } } : g.resolve(this.game.state, ctx);
    const changes = {};
    const deductions = {};
    for (const p of this.game.roster) {
      const earned = Number(res.points?.[p.id] ?? 0);
      // a normal loss already scores 0; only a game's stated worst case costs a point, with its reason
      const why = !skipped ? res.deduct?.[p.id] : null;
      const deduction = why ? 1 : 0;
      changes[p.id] = earned - deduction;
      if (deduction) deductions[p.id] = { amount: 1, reason: why };
      const player = this.player(p.id);
      if (player) player.stats.points += changes[p.id];
    }
    if (g.id === 'roulette' && !skipped) {
      const target = this.player(this.game.state.targetId);
      if (target) target.stats.rouletteHits += 1;
    }
    for (const id of res.winners) {
      const p = this.player(id);
      if (!p) continue;
      p.stats.wins += 1;
      if (g.kind === 'reflex') p.stats.reflexWins += 1;
    }
    this.lastResult = {
      gameId: g.id,
      round: this.round,
      headline: res.headline,
      winners: res.winners,
      losers: res.losers,
      table: res.table,
      reveal: res.reveal ?? null,
      points: changes,
      earned: res.points ?? {},
      deductions,
      gallery: res.gallery ?? null,
      roster: this.game.roster.map((p) => p.id),
    };
    this.history.push({ round: this.round, gameId: g.id, headline: res.headline });
    this.game = null;
    this.enterBriefing(now);
    if (!this.isFinal()) this.pickNext();
    else this.nextGameId = null;
  }

  skipRound(by, now) {
    if (!this.canControl(by)) return;
    if (this.phase === 'playing') this.finishGame(now, true);
    else if (this.phase === 'intro') {
      this.pickNext();
      this.enterBriefing(now);
    }
  }

  // ------------------------------------------------------------ missions
  assignMission(id) {
    const others = this.players.filter((p) => p.id !== id);
    if (!others.length) return;
    const target = others[Math.floor(rng() * others.length)];
    this.missions[id] = { text: MISSIONS[Math.floor(rng() * MISSIONS.length)], target: target.id };
  }

  // A player still holding an unclaimed mission of their own: the moment the prank question can be
  // confused with their own mission button.
  hasOpenMission(id) {
    return !!this.missions[id] && !this.claims.some((c) => c.from === id);
  }

  claimMission(id, now = Date.now()) {
    const m = this.missions[id];
    if (!m || this.claims.some((c) => c.from === id)) return null;
    const c = { id: 'c' + randomBytes(3).toString('hex'), from: id, target: m.target, text: m.text, at: now };
    this.claims.push(c);
    this.touch();
    return c;
  }

  // returns what analytics needs about the answer (null when the answer was ignored)
  answerClaim(by, claimId, yes, now = Date.now()) {
    const c = this.claims.find((x) => x.id === claimId);
    if (!c || c.target !== by) return null;
    const answer = { claim: c, yes, hadOpenMission: this.hasOpenMission(by), msSinceClaim: Math.max(0, now - (c.at ?? now)) };
    this.claims = this.claims.filter((x) => x !== c);
    if (yes) {
      const from = this.player(c.from);
      if (from) from.stats.missionsDone += 1;
      // applied once: the claim was removed above, so a repeated answer finds nothing
      if (from) from.stats.points += 2;
      const target = this.player(c.target);
      if (target) target.stats.points -= 1;
      this.assignMission(c.from);
    }
    this.touch();
    return answer;
  }

  // ------------------------------------------------------------ the end
  endNight() {
    this.claims = [];
    if (this.phase === 'boat') {
      this.awards = boatAwards(this.boat, this.players);
      for (const p of this.players) p.stats.points = this.boat.points[p.id] ?? 0;
      this.phase = 'ended';
      this.touch();
      return;
    }
    const ps = this.players;
    const best = (f) => (ps.length ? [...ps].sort((a, b) => f(b) - f(a))[0] : null);
    const awards = [];
    if (ps.length) {
      const champ = best((p) => p.stats.points);
      for (const p of ps.filter((p) => p.stats.points === champ.stats.points)) awards.push({ key: 'champion-' + p.id, title: 'البطل', icon: '🏆', pid: p.id, value: `${p.stats.points} نقطة` });
      const fast = best((p) => p.stats.reflexWins);
      if (fast.stats.reflexWins) awards.push({ key: 'fastest', title: 'أسرع صوابع', icon: '⚡', pid: fast.id, value: `${fast.stats.reflexWins} مكسب` });
      const mag = best((p) => p.stats.rouletteHits);
      if (mag.stats.rouletteHits) awards.push({ key: 'magnet', title: 'مغناطيس الروليت', icon: '🎯', pid: mag.id, value: `${mag.stats.rouletteHits}×` });
      const agent = best((p) => p.stats.missionsDone);
      if (agent.stats.missionsDone) awards.push({ key: 'agent', title: 'العميل السري', icon: '🕶️', pid: agent.id, value: `${agent.stats.missionsDone} مهمة` });
    }
    this.awards = awards;
    this.phase = 'ended';
    this.phaseEndsAt = null;
    this.touch();
  }

  end(by) {
    if (!this.canControl(by)) return;
    if (this.phase === 'lobby' || this.phase === 'ended') return;
    if (this.phase === 'playing' && this.game) this.game = null;
    this.endNight();
  }

  toLobby(by) {
    if (!this.canControl(by)) return;
    this.phase = 'lobby';
    this.round = 0;
    this.game = null;
    this.boat = null;
    this.lastResult = null;
    this.awards = null;
    this.ready = [];
    this.steps = {};
    this.claims = [];
    this.missions = {};
    this.recent = [];
    this.history = [];
    for (const p of this.players) {
      p.late = false;
      p.excluded = false;
      p.stats = { points: 0, rouletteHits: 0, reflexWins: 0, wins: 0, missionsDone: 0 };
    }
    this.touch();
  }

  playAgain(by, now) {
    if (!this.canControl(by) || this.phase !== 'ended') return;
    this.toLobby(by);
    this.start(by, now);
  }

  // ------------------------------------------------------------ boat
  boatCtx(now) {
    return {
      now,
      rng,
      connected: (id) => !!this.player(id)?.connected,
      isHost: (id) => this.canControl(id),
    };
  }
  boatAction(by, act, now) {
    if (this.phase !== 'boat' || !this.boat) return;
    const n = boatAct(this.boat, by, act, this.boatCtx(now));
    if (n !== this.boat) {
      this.boat = n;
      this.touch();
    }
  }

  // ------------------------------------------------------------ snapshots
  snapshot(viewer, now) {
    const me = viewer.role === 'player' ? viewer.playerId : null;
    const g = this.game && getGame(this.game.id);
    const gameView = this.phase === 'playing' && g ? g.view(this.game.state, me, this.gameCtx(now)) : null;
    const snap = {
      code: this.code,
      serverNow: now,
      version: this.version,
      role: viewer.role,
      me,
      hostId: this.hostId,
      hasDisplay: !!this.displayToken,
      phase: this.phase,
      round: this.round,
      settings: this.settings,
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        color: p.color,
        sticker: p.sticker,
        connected: p.connected,
        awayFor: p.awaySince ? now - p.awaySince : 0,
        awaySince: p.awaySince ?? null, // R-04: screens count the away time themselves
        excluded: p.excluded,
        late: p.late,
        stats: { points: this.phase === 'boat' ? this.boat.points[p.id] ?? 0 : p.stats.points },
      })),
      phaseEndsAt: this.phaseEndsAt,
      currentGameId: this.game?.id ?? null,
      roster: this.game ? this.game.roster.map((p) => p.id) : null,
      nextGameId: this.nextGameId,
      fallbackNote: this.fallbackNote,
      final: this.isFinal(),
      game: gameView,
      lastResult: this.lastResult,
      ready: this.ready,
      steps: this.steps,
      waitingOn: this.phase === 'briefing' ? this.waitingOn().map((p) => p.id) : [],
      mission: me && this.missions[me] ? { ...this.missions[me], claimed: this.claims.some((c) => c.from === me) } : null,
      claims: me ? this.claims.filter((c) => c.target === me) : [],
      history: this.history.slice(-30),
      awards: this.awards,
      boat: this.phase === 'boat' && this.boat ? boatView(this.boat, me) : null,
      waterBreak: this.phase === 'briefing' && this.round > 0 && this.round % 5 === 0 && !this.isFinal(),
    };
    if (me) {
      const p = this.player(me);
      if (p) snap.token = p.token;
    }
    return snap;
  }
}

export { META };
