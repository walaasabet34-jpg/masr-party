// Monte-Carlo of each game's resolve() with bots of skill s in [0,1]. Not a model of real humans:
// it measures what the RULES do with a skill gap (luck vs skill, point spread, deductions).
import { GAMES } from '/home/user/masr-party/server/games/index.js';
import { rng } from '/home/user/masr-party/server/lib/util.js';
const N = Number(process.argv[2] || 6), RUNS = Number(process.argv[3] || 300);
const R = Math.random;
function play(g, players) {
  const skill = Object.fromEntries(players.map((p) => [p.id, p.s]));
  let now = 1_000_000, s = g.setup({ rng, players, mode: 'medium', seen: new Set(), now });
  const ctx = () => ({ rng, players, mode: 'medium', seen: new Set(), now });
  const inp = (id, x) => { s = g.onInput(s, id, x, ctx()); };
  const step = 50; const end = now + g.durationMs + 2000;
  const acted = {};
  while (now < end) {
    if (g.onTick) s = g.onTick(s, ctx());
    const v = (id) => g.view(s, id, ctx());
    for (const p of players) {
      const k = skill[p.id]; const id = p.id;
      const chance = (x) => R() < x;
      switch (g.id) {
        case 'tap-race': { const w = v(id); if (w.go && !acted[id]) { const rt = 250 + (1 - k) * 450 + R() * 120; acted[id] = now + rt; } if (acted[id] && now >= acted[id] && !(id in s.taps)) inp(id, { type: 'tap', payload: Math.round(250 + (1 - k) * 450) }); if (!w.go && chance(0.0015 * (1 - k))) inp(id, { type: 'tap' }); break; }
        case 'tap-frenzy': if (s.startAt !== null) inp(id, { type: 'tap', payload: { n: Math.round(2 + 4 * k * R()) } }); break;
        case 'stop-at-ten': if (s.startAt !== null && !(id in s.stops) && now - s.startAt >= 10000 + (R() - 0.5) * 2 * (300 + 2000 * (1 - k))) inp(id, { type: 'stop' }); break;
        case 'count-it': { if (s.startAt && now > s.startAt + 5400 && !(id in s.guesses)) inp(id, { type: 'guess', payload: Math.max(0, Math.round(s.answer + (R() - 0.5) * 2 * (1 + 8 * (1 - k)))) }); break; }
        case 'close-call': if (!(id in s.guesses) && chance(0.05)) inp(id, { type: 'guess', payload: Math.max(0, Math.round(s.answer * (1 + (R() - 0.5) * (0.2 + 1.2 * (1 - k))))) }); break;
        case 'hot-take': if (!(id in s.rates) && chance(0.05)) inp(id, { type: 'rate', payload: 1 + Math.floor(R() * 10) }); break;
        case 'most-likely-to': if (!(id in s.votes) && chance(0.05)) inp(id, { type: 'vote', payload: players[Math.floor(R() * players.length)].id }); break;
        case 'hot-potato': if (s.holder === id && chance(0.02 + 0.2 * k)) { const o = players.filter((q) => q.id !== id); inp(id, { type: 'pass', payload: o[Math.floor(R() * o.length)].id }); } break;
        case 'roulette': break;
        case 'rock-paper-scissors': inp(id, { type: 'throw', payload: Math.floor(R() * 3) }); break;
        case 'penalty-kicks': { const d = ['right', 'middle', 'left'][Math.floor(R() * 3)]; inp(id, { type: 'shoot', payload: d }); inp(id, { type: 'dive', payload: d === 'left' ? 'right' : d }); if (!s.duelists.includes(id)) inp(id, { type: 'bet', payload: s.duelists[Math.floor(R() * 2)] }); break; }
        case 'quick-draw': { const w = v(id); if (s.duelists.includes(id)) { if (w.drawn && !acted[id]) acted[id] = now + 250 + (1 - k) * 450 + R() * 120; if (acted[id] && now >= acted[id]) inp(id, { type: 'shoot', payload: Math.round(250 + (1 - k) * 450) }); } else if (!w.drawn) inp(id, { type: 'bet', payload: s.duelists[Math.floor(R() * 2)] }); break; }
        case 'whack-a-mole': { if (s.startAt === null) break; const t = now - s.startAt; s.moles.forEach((m, i) => { if (t >= m.at + 200 + (1 - k) * 500 && t <= m.at + m.up && !m.bomb && chance(0.08 + 0.3 * k)) inp(id, { type: 'whack', payload: { k: i } }); if (m.bomb && t >= m.at && t <= m.at + m.up && chance(0.01 * (1 - k))) inp(id, { type: 'whack', payload: { k: i } }); }); break; }
        case 'snap': { if (s.startAt === null) break; const t = now - s.startAt; const i = s.cards.findIndex((c) => t >= c.at && t < c.at + c.dur); const c = s.cards[i]; if (c && c.a === c.b && t - c.at > 200 + (1 - k) * 500 && chance(0.4)) inp(id, { type: 'snap' }); if (c && c.a !== c.b && chance(0.003 * (1 - k))) inp(id, { type: 'snap' }); break; }
        default: {
          // generic "race" games: answer correctly with prob 0.6+0.35k every ~ (700..1700ms by skill)
          if (s.qs && s.startAt !== null) { const me = s.progress[id] ?? { i: 0, doneAt: null }; if (me.doneAt === null && (!acted[id] || now >= acted[id])) { acted[id] = now + 700 + (1 - k) * 1600 + R() * 400; const q = s.qs[me.i]; const ok = chance(0.6 + 0.35 * k); inp(id, { type: 'answer', payload: { i: me.i, choice: ok ? q.answer : (q.answer + 1) % q.options.length } }); } }
        }
      }
    }
    if (g.isComplete(s, ctx())) break;
    now += step;
  }
  return g.resolve(s, ctx());
}

const SIMPLE = ['tap-race','tap-frenzy','stop-at-ten','quick-draw','whack-a-mole','snap','colour-clash','quick-math','finish-proverb','count-it','close-call','true-or-false','emoji-riddle','most-likely-to','zoom-in','order-up','number-rush','hot-take','hot-potato','penalty-kicks','rock-paper-scissors','roulette'];
const pool = GAMES.filter((g) => SIMPLE.includes(g.id));
const NIGHTS = Number(process.argv[4] || 200), ROUNDS = Number(process.argv[5] || 10);
let bestWins = 0, flippedByRoulette = 0, ties = 0, rouletteNights = 0, margin = 0;
for (let k = 0; k < NIGHTS; k++) {
  const players = Array.from({ length: N }, (_, i) => ({ id: 'p' + i, name: 'p' + i, s: i / (N - 1) }));
  const tot = Object.fromEntries(players.map((p) => [p.id, 0]));
  const noRoul = Object.fromEntries(players.map((p) => [p.id, 0]));
  let hadR = false;
  for (let r = 0; r < ROUNDS; r++) {
    const g = pool[Math.floor(Math.random() * pool.length)];
    const res = play(g, players);
    for (const p of players) { const d = (res.points?.[p.id] ?? 0) - (res.deduct?.[p.id] ? 1 : 0); tot[p.id] += d; if (g.id !== 'roulette') noRoul[p.id] += d; }
    if (g.id === 'roulette') hadR = true;
  }
  const top = (t) => { const m = Math.max(...Object.values(t)); return Object.keys(t).filter((k) => t[k] === m); };
  const champ = top(tot), champNR = top(noRoul);
  if (champ.includes('p' + (N - 1))) bestWins++;
  if (champ.length > 1) ties++;
  if (hadR) { rouletteNights++; if (champ.join() !== champNR.join()) flippedByRoulette++; }
  const sorted = Object.values(tot).sort((a, b) => b - a); margin += sorted[0] - sorted[1];
}
console.log(JSON.stringify({ N, ROUNDS, NIGHTS, mostSkilledIsChampionPct: Math.round(100 * bestWins / NIGHTS), sharedTitlePct: Math.round(100 * ties / NIGHTS), nightsWithRoulettePct: Math.round(100 * rouletteNights / NIGHTS), rouletteChangedChampionPctOfThoseNights: rouletteNights ? Math.round(100 * flippedByRoulette / rouletteNights) : 0, avgLeadOverSecond: +(margin / NIGHTS).toFixed(2) }));
