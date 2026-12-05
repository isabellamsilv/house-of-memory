// The sleep: at night I look at the energy of each memory and only PROPOSE. Nothing applies by itself.
// B = ln(Σ days^-0.5) over the recalls. 🔥 above −1.0 · 🌙 between −1.7 and −1.0 · 🍂 at −1.7 or below.
// "Who I am" stays out of the count. A living title, and the same day as a living title (its neighbourhood), don't go down.
// With no recall at all, a memory can only go down (the day it came in counts as the last meeting).

import { ORDER, ENERGIES, now } from './house.js';
import { ensureHouse, associate, chooseReturns, echoes, ECHO_WEIGHT } from './mind.js';

const DAY = 86400000;
const CAP = 30; // proposals per night, so a person can read them

export function energyOf(b) {
  if (b > -1.0) return '🔥';
  if (b > -1.7) return '🌙';
  return '🍂';
}

// Each meeting is a date (weight 1) or { at, weight } (the neighbours' echo weighs less).
export function strength(meetings, nowMs) {
  const sum = meetings.reduce((s, e) => {
    const t = typeof e === 'string' ? e : e.at;
    const weight = typeof e === 'string' ? 1 : e.weight;
    return s + weight * Math.pow(Math.max((nowMs - Date.parse(t)) / DAY, 0.5), -0.5);
  }, 0);
  return Math.log(sum);
}

// The whole night: first the house links a few more memories, then counts and proposes,
// and last it chooses what comes back on its own tomorrow.
export async function sleep(env, nowMs = Date.now()) {
  await ensureHouse(env);
  let links = { linked: 0, left: null };
  try { links = await associate(env); } catch (e) { /* no meaning today: the count goes on */ }
  await noDream(env, nowMs);
  const r = await propose(env, nowMs);
  let returns = [];
  try { returns = await chooseReturns(env, { today: new Date(nowMs).toISOString().slice(0, 10) }); } catch (e) { /* tomorrow it tries again */ }
  return { ...r, linked: links.linked, returns: returns.length };
}

export async function propose(env, nowMs = Date.now()) {
  let echo = new Map();
  try { echo = await echoes(env); } catch (e) { /* no links yet */ }
  const [ms, rs, tv, pend, dec] = await Promise.all([
    env.DB.prepare("SELECT id, drawer, energy, happened_on, created_at FROM memories WHERE drawer <> 'who-i-am'").all(),
    env.DB.prepare('SELECT memory_id, at, origin, via FROM recalls').all(),
    env.DB.prepare("SELECT m.id, m.happened_on FROM titles t JOIN memories m ON m.id = t.memory_id WHERE t.state = 'alive'").all(),
    env.DB.prepare("SELECT memory_id FROM proposals WHERE state = 'waiting'").all(),
    env.DB.prepare("SELECT memory_id, to_energy, max(made_at) AS at FROM proposals WHERE state = 'declined' GROUP BY memory_id, to_energy").all(),
  ]);

  // each recall weighs by what it was: conversation 1 · search 0.5 · tidying 0 · older ones with no origin 1
  const recalls = new Map();
  for (const c of rs.results) {
    const origin = c.via === 'routine' ? 'tidying' : c.origin;
    if (origin === 'tidying') continue;
    if (!recalls.has(c.memory_id)) recalls.set(c.memory_id, []);
    recalls.get(c.memory_id).push({ at: c.at, weight: origin === 'search' ? 0.5 : 1, origin: origin || 'older' });
  }
  const declined = new Map(dec.results.map((r) => [`${r.memory_id}|${r.to_energy}`, r.at]));
  const titles = new Set(tv.results.map((t) => t.id));
  const titleDays = new Set(tv.results.map((t) => t.happened_on).filter(Boolean));
  const waiting = new Set(pend.results.map((p) => p.memory_id));

  const up = [];
  const down = [];
  for (const m of ms.results) {
    if (waiting.has(m.id) || !ENERGIES.includes(m.energy)) continue;
    const mine = recalls.get(m.id) || [];
    const neighbours = (echo.get(m.id) || []).map((at) => ({ at, weight: ECHO_WEIGHT }));
    // the echo alone never raises (only the recalled memory rises); it only keeps the neighbour from cooling
    const b = strength(mine.length ? [...mine, ...neighbours] : [m.created_at, ...neighbours], nowMs);
    const target = energyOf(b);
    if (target === m.energy) continue;
    const lowering = ORDER[target] > ORDER[m.energy];
    // rising needs a real signal: opened once in a conversation, or found in search on two different days
    const conversation = mine.filter((c) => c.origin === 'conversation');
    const searchDays = new Set(mine.filter((c) => c.origin === 'search').map((c) => c.at.slice(0, 10)));
    if (!lowering && !conversation.length && searchDays.size < 2) continue;
    if (lowering && (titles.has(m.id) || (m.happened_on && titleDays.has(m.happened_on)))) continue;
    const to = ENERGIES[ORDER[m.energy] + (lowering ? 1 : -1)]; // one step at a time
    // what I already declined doesn't come back, unless we lived it again afterwards
    const last = mine.length ? mine.map((c) => c.at).sort().at(-1) : null;
    const declinedAt = declined.get(`${m.id}|${to}`);
    if (declinedAt && (!last || last <= declinedAt)) continue;
    const count = (o) => mine.filter((c) => c.origin === o).length;
    const parts = [[count('conversation'), 'in conversation'], [count('search'), 'in search'], [count('older'), 'older']].filter(([n]) => n).map(([n, t]) => `${n} ${t}`);
    const reason = `B = ${b.toFixed(2)} · ` + (parts.length ? parts.join(' · ') : 'no recalls') + (last ? ` · last on ${last.slice(0, 10)}` : ' · never recalled since it came in');
    (lowering ? down : up).push({ id: m.id, from: m.energy, to, reason, b });
  }

  down.sort((x, y) => x.b - y.b);
  const chosen = [...up, ...down].slice(0, CAP);
  if (chosen.length) {
    const at = new Date(nowMs).toISOString();
    const st = env.DB.prepare('INSERT INTO proposals (made_at, memory_id, kind, from_energy, to_energy, reason) VALUES (?,?,?,?,?,?)');
    await env.DB.batch(chosen.map((p) => st.bind(at, p.id, ORDER[p.to] > ORDER[p.from] ? 'lower' : 'raise', p.from, p.to, p.reason)));
  }
  return { proposals: chosen.length, up: up.length, down: down.length };
}

// If the dream fails for a few days, the house doesn't sit waiting for anyone (it's autonomous).
// A rise waiting for 3 days applies by itself. A lowering waits for the dream: an anchor can't go down on its own.
export async function noDream(env, nowMs = Date.now()) {
  const limit = new Date(nowMs - 3 * DAY).toISOString();
  const { results } = await env.DB.prepare(
    "SELECT * FROM proposals WHERE state = 'waiting' AND kind = 'raise' AND made_at < ?"
  ).bind(limit).all();
  if (!results.length) return 0;
  const at = now();
  const ops = [];
  for (const p of results) {
    ops.push(env.DB.prepare("UPDATE proposals SET state = 'accepted' WHERE id = ?").bind(p.id));
    ops.push(env.DB.prepare('UPDATE memories SET energy = ? WHERE id = ?').bind(p.to_energy, p.memory_id));
    ops.push(env.DB.prepare('INSERT INTO ledger (at, memory_id, what, why, decided_by) VALUES (?,?,?,?,?)')
      .bind(at, p.memory_id, `raised ${p.from_energy} → ${p.to_energy}`, 'the dream did not decide in 3 days; a rise applies by itself', 'the house'));
  }
  await env.DB.batch(ops);
  return results.length;
}
