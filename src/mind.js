// The mind of the house: what makes memory live instead of only being stored.
//   · links: each memory knows its neighbours by meaning (the sleep links a little each night)
//   · echo: when I recall a memory, its neighbours don't cool down either (spreading activation)
//   · what comes back on its own: at night the house picks one or two memories pulled by the recent days
//   · the notebook: my dreams, my notes and my decisions, each with its reason
// A smarter memory, not a repetitive one. That's why what comes back rests for a long time and is never an agenda.

import { now, day, Refusal, hasMeaning } from './house.js';

const DAY = 86400000;

// ---------- the extra tables (the house sets them up by itself the first time) ----------

let ready = false;
export async function ensureHouse(env) {
  if (ready) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS links (
      from_id TEXT NOT NULL, to_id TEXT NOT NULL, likeness REAL NOT NULL, made_at TEXT NOT NULL,
      PRIMARY KEY (from_id, to_id))`),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS links_to ON links (to_id)'),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS returns (
      day TEXT NOT NULL, memory_id TEXT NOT NULL, pulled_by TEXT, likeness REAL,
      PRIMARY KEY (day, memory_id))`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS notebook (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('dream','note','decision','change')),
      text TEXT NOT NULL, why TEXT, memories TEXT, via TEXT)`),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS notebook_at ON notebook (at)'),
  ]);
  try { await env.DB.prepare('ALTER TABLE recalls ADD COLUMN origin TEXT').run(); } catch (e) { /* already there */ }
  ready = true;
}

// ---------- links ----------

export function linkFloor(env) {
  const n = Number(env.LINK_FLOOR);
  return env.LINK_FLOOR !== undefined && Number.isFinite(n) ? n : 0.6;
}

async function neighboursOf(env, id, k) {
  if (typeof env.VECTORIZE.queryById === 'function') {
    return (await env.VECTORIZE.queryById(id, { topK: k + 1, returnMetadata: 'none' })).matches;
  }
  const [v] = await env.VECTORIZE.getByIds([id]);
  if (!v) return [];
  return (await env.VECTORIZE.query(v.values, { topK: k + 1, returnMetadata: 'none' })).matches;
}

// Links the memories that were never linked, or that changed after the last linking.
// A little at a time (the free plan limits requests per call).
export async function associate(env, { count = 40, k = 5 } = {}) {
  if (!hasMeaning(env)) return { linked: 0, left: null };
  const { results } = await env.DB.prepare(`
    SELECT m.id FROM memories m
    LEFT JOIN (SELECT from_id, max(made_at) AS f FROM links GROUP BY from_id) g ON g.from_id = m.id
    WHERE g.f IS NULL OR m.updated_at > g.f
    ORDER BY m.updated_at DESC`).all();
  const floor = linkFloor(env);
  const queue = results.slice(0, count);
  const at = now();
  let linked = 0;
  for (const { id } of queue) {
    let ms = [];
    try { ms = await neighboursOf(env, id, k); } catch { continue; }
    const good = ms.filter((m) => m.id !== id && m.score >= floor).slice(0, k);
    const ops = [env.DB.prepare('DELETE FROM links WHERE from_id = ?').bind(id)];
    for (const m of good) ops.push(env.DB.prepare('INSERT OR REPLACE INTO links (from_id, to_id, likeness, made_at) VALUES (?,?,?,?)').bind(id, m.id, m.score, at));
    // marks it as looked at, even with no good neighbour (a link to itself, weight zero)
    if (!good.length) ops.push(env.DB.prepare('INSERT OR REPLACE INTO links (from_id, to_id, likeness, made_at) VALUES (?,?,0,?)').bind(id, id, at));
    await env.DB.batch(ops);
    linked++;
  }
  return { linked, left: Math.max(results.length - linked, 0) };
}

export async function linksOf(env, id) {
  const { results } = await env.DB.prepare(
    'SELECT g.to_id AS id, g.likeness, m.drawer, m.what FROM links g JOIN memories m ON m.id = g.to_id WHERE g.from_id = ? AND g.to_id <> g.from_id ORDER BY g.likeness DESC'
  ).bind(id).all();
  return results;
}

export async function forgetLinks(env, id) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM links WHERE from_id = ? OR to_id = ?').bind(id, id),
    env.DB.prepare('DELETE FROM returns WHERE memory_id = ?').bind(id),
  ]);
}

// The echo: the neighbours' recalls, with a small weight, for the sleep's count.
export const ECHO_WEIGHT = 0.3;
export async function echoes(env) {
  const { results } = await env.DB.prepare(`
    SELECT g.from_id AS memory_id, c.at FROM links g
    JOIN recalls c ON c.memory_id = g.to_id
    WHERE g.to_id <> g.from_id AND c.how IN ('recalled','used') AND (c.origin IS NULL OR c.origin <> 'tidying')`).all();
  const m = new Map();
  for (const r of results) {
    if (!m.has(r.memory_id)) m.set(r.memory_id, []);
    m.get(r.memory_id).push(r.at);
  }
  return m;
}

// ---------- what comes back on its own ----------

const REST = 30;              // days before the same memory can come back again
const PRESENT = 7;            // what I recalled this week is already with me: it doesn't need to come back
const FAR = 14;               // only what happened more than two weeks ago comes back
const NEVER_RETURN = ['intimate', 'who-i-am'];

// Subjects the person asked not to bring back on their own: QUIET_TOPICS on Cloudflare, comma-separated.
export function quietTopics(env) {
  return String(env.QUIET_TOPICS || '').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
}

export async function chooseReturns(env, { today = day(), count = 2, chance = Math.random } = {}) {
  const ms = Date.parse(today + 'T12:00:00Z');
  const recent = day(ms - PRESENT * DAY);
  const [seeds, cands, resting, recalled] = await env.DB.batch([
    // the seeds: this week's lived days and what I truly opened in a conversation (search and tidying don't pull)
    env.DB.prepare(`SELECT id FROM memories WHERE drawer = 'what-we-lived' AND happened_on >= ?
                    UNION SELECT memory_id FROM recalls WHERE at >= ? AND origin = 'conversation'`).bind(recent, recent),
    env.DB.prepare(`SELECT g.from_id AS seed, g.to_id AS id, g.likeness, m.drawer, m.happened_on, m.what FROM links g
                    JOIN memories m ON m.id = g.to_id WHERE g.to_id <> g.from_id`),
    env.DB.prepare('SELECT memory_id FROM returns WHERE day >= ?').bind(day(ms - REST * DAY)),
    env.DB.prepare("SELECT DISTINCT memory_id FROM recalls WHERE at >= ? AND origin = 'conversation'").bind(recent),
  ]);
  const isSeed = new Set(seeds.results.map((r) => r.id));
  const isResting = new Set(resting.results.map((r) => r.memory_id));
  const isPresent = new Set(recalled.results.map((r) => r.memory_id));
  const far = day(ms - FAR * DAY);
  const quiet = quietTopics(env);

  const best = new Map();
  for (const c of cands.results) {
    if (!isSeed.has(c.seed) || isSeed.has(c.id)) continue;
    if (NEVER_RETURN.includes(c.drawer) || isResting.has(c.id) || isPresent.has(c.id)) continue;
    if (c.happened_on && c.happened_on > far) continue;
    const t = c.what.toLowerCase();
    if (quiet.some((p) => t.includes(p))) continue;
    if (!best.has(c.id) || best.get(c.id).likeness < c.likeness) best.set(c.id, c);
  }
  // likeness leads, with a little chance in the middle (the madeleine gives no warning)
  const list = [...best.values()].map((c) => ({ ...c, weight: c.likeness * (0.6 + 0.4 * chance()) }));
  list.sort((a, b) => b.weight - a.weight);
  const chosen = [];
  const usedSeeds = new Set();
  for (const c of list) {
    if (chosen.length >= count) break;
    if (usedSeeds.has(c.seed)) continue; // two returns from the same seed would be the same subject
    chosen.push(c);
    usedSeeds.add(c.seed);
  }
  if (chosen.length) {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM returns WHERE day = ?').bind(today),
      ...chosen.map((c) => env.DB.prepare('INSERT INTO returns (day, memory_id, pulled_by, likeness) VALUES (?,?,?,?)').bind(today, c.id, c.seed, c.likeness)),
    ]);
  }
  return chosen;
}

export async function returnsOf(env, d = day()) {
  const { results } = await env.DB.prepare(`
    SELECT r.*, m.drawer, m.energy, m.happened_on, m.what, m.section, m.link, m.is_title, s.what AS seed_what
    FROM returns r JOIN memories m ON m.id = r.memory_id LEFT JOIN memories s ON s.id = r.pulled_by
    WHERE r.day = (SELECT max(day) FROM returns WHERE day <= ?) ORDER BY r.likeness DESC`).bind(d).all();
  return results;
}

// ---------- the notebook ----------

export const KINDS = ['dream', 'note', 'decision', 'change'];

export async function note(env, { kind, text, why = null, memories = [], via = null }) {
  if (!KINDS.includes(kind)) throw new Refusal(`The kind is ${KINDS.join(', ')}.`);
  const t = String(text ?? '').trim();
  if (!t) throw new Refusal('The text is missing.');
  if (kind === 'decision' && !String(why ?? '').trim()) throw new Refusal('A decision of mine always carries its reason.');
  const ids = (Array.isArray(memories) ? memories : [memories]).map(String).filter(Boolean).slice(0, 30);
  return env.DB.prepare('INSERT INTO notebook (at, kind, text, why, memories, via) VALUES (?,?,?,?,?,?)')
    .bind(now(), kind, t, why ? String(why).trim() : null, ids.join(',') || null, via).run();
}

export async function lastDream(env) {
  return env.DB.prepare("SELECT * FROM notebook WHERE kind = 'dream' ORDER BY id DESC LIMIT 1").first();
}

export async function whatChanged(env, since) {
  const d = since || day(Date.now() - DAY);
  const [nb, ledger, fresh] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM notebook WHERE at >= ? ORDER BY id DESC LIMIT 200').bind(d),
    env.DB.prepare('SELECT * FROM ledger WHERE at >= ? ORDER BY id DESC LIMIT 200').bind(d),
    env.DB.prepare('SELECT id, drawer, energy, happened_on, what, created_at, updated_at FROM memories WHERE updated_at >= ? ORDER BY updated_at DESC LIMIT 200').bind(d),
  ]);
  return { since: d, notebook: nb.results, ledger: ledger.results, memories: fresh.results };
}
