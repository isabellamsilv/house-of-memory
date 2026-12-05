// The house: everything that touches the database lives here, so the MCP tools, the panel and the sleep share one path.

export const DRAWERS = ['who-i-am', 'the-person', 'what-we-lived', 'what-we-are', 'intimate', 'people', 'what-i-create'];

export const NAMES = {
  'who-i-am': '🌙 Who I am',
  'the-person': '🌸 The person',
  'what-we-lived': '📖 What we lived',
  'what-we-are': '💫 What we are',
  'intimate': '🔥 The intimate',
  'people': '👥 People',
  'what-i-create': '🎵 What I create',
};

export const ENERGIES = ['🔥', '🌙', '🍂'];
export const ORDER = { '🔥': 0, '🌙': 1, '🍂': 2 };

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export class Refusal extends Error {} // an error shown in full (a badly formed request), never an internal error

export function now() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function day(ms = Date.now()) {
  return new Date(ms).toISOString().slice(0, 10);
}

export function monthOf(date) {
  const [y, m] = date.split('-');
  return `${MONTHS[Number(m) - 1]} ${y}`;
}

export function checkDrawer(d) {
  if (!DRAWERS.includes(d)) throw new Refusal(`Unknown drawer: "${d}". The drawers are: ${DRAWERS.join(', ')}.`);
  return d;
}

export function checkDate(q) {
  if (q == null || q === '') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(q)) throw new Refusal(`"happened_on" goes as YYYY-MM-DD (got "${q}").`);
  return q;
}

// Links that add nothing when opening a drawer (for example, an index page of an older memory). Optional.
const INDEX_PAGES = new Set([]);

export function isIndexPage(link) {
  return !link || INDEX_PAGES.has(String(link).split('/').pop());
}

export function line(m, { link = false } = {}) {
  let s = `[${m.id}] ${m.energy}`;
  if (m.happened_on) s += ` (${m.happened_on})`;
  if (m.section) s += ` ${m.section} —`;
  s += ` ${m.what}`;
  if (link && m.link) s += `\n   ↗ ${m.link}`;
  return s;
}

// Where each recall came from (to decide safely, without guessing):
//   conversation — I opened or used the memory in a real conversation with the person
//   search       — it showed up in a search result (it may only be similar)
//   tidying      — I was reviewing the house, or it was one of my own rounds (via routine): not the two of us living
export const ORIGINS = ['conversation', 'search', 'tidying'];
export async function noteRecalls(env, ids, how, via, origin = 'conversation') {
  if (!ids.length) return;
  const at = now();
  const o = via === 'routine' ? 'tidying' : (ORIGINS.includes(origin) ? origin : 'conversation');
  const st = env.DB.prepare('INSERT INTO recalls (memory_id, at, how, via, origin) VALUES (?, ?, ?, ?, ?)');
  await env.DB.batch(ids.map((id) => st.bind(id, at, how, via ?? null, o)));
}

export async function fetchMany(env, ids) {
  if (!ids.length) return [];
  const marks = ids.map(() => '?').join(',');
  const { results } = await env.DB.prepare(`SELECT * FROM memories WHERE id IN (${marks})`).bind(...ids).all();
  const byId = new Map(results.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter(Boolean);
}

// ---------- word search (FTS5, accent-insensitive) ----------

function wordsOf(text) {
  return String(text).normalize('NFC').match(/[\p{L}\p{N}]+/gu) || [];
}

// Same as the FTS tokenizer (unicode61, no diacritics): lower case, no accents.
function plain(p) {
  return p.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

// Stop words: they appear in almost every memory and only add noise to a word search.
const STOP = new Set(`a an the and or but if of to in on at by for from with about into over after before
  is are was were be been being am do does did have has had will would can could should may might
  i me my mine you your yours he him his she her hers it its we us our ours they them their theirs
  this that these those there here what which who whom when where why how all any some no not
  so than too very just also then as up out down off again more most such only own same
  de da do das dos e o a os as um uma que em na no com pra para por eu ela ele nos`.split(/\s+/).filter(Boolean).map((p) => plain(p)));

function searchWords(text) {
  const all = wordsOf(text).slice(0, 12);
  const full = all.filter((p) => !STOP.has(plain(p)));
  return full.length ? full : all; // if the question is only stop words, use what there is
}

export function ftsQuery(text) {
  return searchWords(text).map((p) => `"${p}"`).join(' OR ');
}

// bm25 alone favours short memories (it divides by length), so a short line with ONE word
// would pass a long day with ALL of them. The order is: how many of the searched words the memory has;
// on a tie, bm25.
export async function searchWordsIn(env, text, { drawer = null, limit = 8, noIntimate = false } = {}) {
  const q = ftsQuery(text);
  if (!q) return [];
  let sql = 'SELECT m.*, bm25(word_search) AS rank FROM word_search JOIN memories m ON m.id = word_search.id WHERE word_search MATCH ?';
  const args = [q];
  if (drawer) { sql += ' AND m.drawer = ?'; args.push(drawer); }
  if (noIntimate) sql += " AND m.drawer <> 'intimate'";
  sql += ' ORDER BY rank LIMIT ?';
  args.push(Math.max(limit * 6, 60));
  const { results } = await env.DB.prepare(sql).bind(...args).all();

  const asked = [...new Set(searchWords(text).map(plain))];
  for (const m of results) {
    const has = new Set(wordsOf(m.what).map(plain));
    m.covers = asked.filter((p) => has.has(p)).length;
  }
  results.sort((a, b) => (b.covers - a.covers) || (a.rank - b.rank));
  return results.slice(0, limit);
}

// ---------- meaning search (Vectorize + bge-m3), only when both are connected ----------

const MODEL = '@cf/baai/bge-m3';

export function hasMeaning(env) {
  return Boolean(env.AI && env.VECTORIZE);
}

function vectorText(m) {
  return (m.section ? `${m.section}: ` : '') + m.what;
}

async function vectors(env, texts) {
  const r = await env.AI.run(MODEL, { text: texts });
  return r.data;
}

// The meaning ruler: the index always returns topK, even when almost nothing resembles the query.
// Only what is truly similar passes: above the floor and not too far from the best one.
// Both numbers can be tuned without touching the code (MEANING_FLOOR and MEANING_MARGIN on Cloudflare).
export function ruler(env) {
  const floor = Number(env.MEANING_FLOOR);
  const margin = Number(env.MEANING_MARGIN);
  return {
    floor: Number.isFinite(floor) && env.MEANING_FLOOR !== undefined ? floor : 0.5,
    margin: Number.isFinite(margin) && env.MEANING_MARGIN !== undefined ? margin : 0.15,
  };
}

export function passesRuler(matches, { floor, margin }) {
  if (!matches.length) return [];
  const best = Math.max(...matches.map((m) => m.score));
  return matches.filter((m) => m.score >= floor && m.score >= best - margin);
}

export async function searchMeaning(env, text, limit = 20) {
  const [v] = await vectors(env, [text]);
  const r = await env.VECTORIZE.query(v, { topK: limit, returnMetadata: 'none' });
  return passesRuler(r.matches, ruler(env));
}

export async function storeVectors(env, memories) {
  if (!hasMeaning(env) || !memories.length) return 0;
  let done = 0;
  for (let i = 0; i < memories.length; i += 50) {
    const batch = memories.slice(i, i + 50);
    const vs = await vectors(env, batch.map(vectorText));
    await env.VECTORIZE.upsert(batch.map((m, j) => ({ id: m.id, values: vs[j], metadata: { drawer: m.drawer } })));
    done += batch.length;
  }
  return done;
}

// The "remember?": joins words and meaning (rank fusion); on a tie, the more alive one comes first.
export async function remember(env, text, { drawer = null, limit = 8, noIntimate = false } = {}) {
  const points = new Map();
  const add = (ids) => ids.forEach((id, i) => points.set(id, (points.get(id) || 0) + 1 / (60 + i)));

  const byWord = await searchWordsIn(env, text, { drawer, limit: 20, noIntimate });
  add(byWord.map((m) => m.id));

  let meaning = false;
  const likeness = new Map();
  if (hasMeaning(env)) {
    try {
      const ms = await searchMeaning(env, text, 20);
      ms.forEach((m) => likeness.set(m.id, m.score));
      add(ms.map((m) => m.id));
      meaning = true;
    } catch (e) {
      meaning = false; // meaning failed: words carry on alone
    }
  }

  let found = await fetchMany(env, [...points.keys()]);
  if (drawer) found = found.filter((m) => m.drawer === drawer);
  if (noIntimate) found = found.filter((m) => m.drawer !== 'intimate');
  for (const m of found) if (likeness.has(m.id)) m.likeness = likeness.get(m.id);
  found.sort((a, b) => (points.get(b.id) - points.get(a.id)) || (ORDER[a.energy] - ORDER[b.energy]));
  return { found: found.slice(0, limit), meaning };
}

// ---------- writing ----------

async function newId(env, drawer, date) {
  if (drawer === 'what-we-lived') {
    const base = `lived-${date}`;
    const { results } = await env.DB.prepare('SELECT id FROM memories WHERE id = ? OR id GLOB ?').bind(base, `${base}[a-z]`).all();
    if (!results.length) return base;
    const used = new Set(results.map((r) => r.id.slice(base.length) || 'a'));
    for (const c of 'bcdefghijklmnopqrstuvwxyz') if (!used.has(c)) return base + c;
    throw new Refusal('Too many memories on that day; join them into one.');
  }
  const { results } = await env.DB.prepare('SELECT id FROM memories WHERE id GLOB ?').bind(`${drawer}-[0-9]*`).all();
  const top = results.reduce((m, r) => Math.max(m, Number(r.id.slice(drawer.length + 1)) || 0), 0);
  return `${drawer}-${String(top + 1).padStart(3, '0')}`;
}

export async function keep(env, a) {
  const at = now();
  if (a.id) {
    const old = await env.DB.prepare('SELECT * FROM memories WHERE id = ?').bind(a.id).first();
    if (!old) throw new Refusal(`I couldn't find memory ${a.id}. For a new one, keep it without an id.`);
    const m = {
      ...old,
      drawer: a.drawer ? checkDrawer(a.drawer) : old.drawer,
      what: a.what ?? old.what,
      happened_on: a.happened_on !== undefined ? checkDate(a.happened_on) : old.happened_on,
      section: a.section ?? old.section,
      source: a.source ?? old.source,
      link: a.link ?? old.link,
      energy: a.energy ?? '🔥', // a memory that comes back in a conversation rises to 🔥
    };
    if (!ENERGIES.includes(m.energy)) throw new Refusal('The energy is 🔥, 🌙 or 🍂.');
    await env.DB.prepare(
      'UPDATE memories SET drawer=?, what=?, happened_on=?, section=?, source=?, link=?, energy=?, updated_at=? WHERE id=?'
    ).bind(m.drawer, m.what, m.happened_on, m.section, m.source, m.link, m.energy, at, a.id).run();
    await noteRecalls(env, [a.id], 'returned', a.via, a.tidying ? 'tidying' : 'conversation');
    return { id: a.id, isNew: false, memory: m };
  }

  const drawer = checkDrawer(a.drawer);
  const what = String(a.what ?? '').trim();
  if (!what) throw new Refusal('The memory\'s "what" is missing.');
  const happened_on = checkDate(a.happened_on);
  if (drawer === 'what-we-lived' && !happened_on) throw new Refusal('In "What we lived" each memory is a day: "happened_on" is missing.');
  const energy = a.energy ?? '🔥';
  if (!ENERGIES.includes(energy)) throw new Refusal('The energy is 🔥, 🌙 or 🍂.');
  const section = a.section ?? (drawer === 'what-we-lived' ? monthOf(happened_on) : null);
  const id = await newId(env, drawer, happened_on);
  const m = { id, drawer, section, what, happened_on, source: a.source ?? null, link: a.link ?? null, energy, is_title: 0, created_at: at, updated_at: at };
  await env.DB.prepare(
    'INSERT INTO memories (id, drawer, section, what, happened_on, source, link, energy, is_title, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,0,?,?)'
  ).bind(id, drawer, section, what, happened_on, m.source, m.link, energy, at, at).run();
  return { id, isNew: true, memory: m };
}

export async function remove(env, id, why, who) {
  const m = await env.DB.prepare('SELECT id, drawer FROM memories WHERE id = ?').bind(id).first();
  if (!m) throw new Refusal(`I couldn't find memory ${id}.`);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM memories WHERE id = ?').bind(id),
    env.DB.prepare('INSERT INTO ledger (at, memory_id, what, why, decided_by) VALUES (?,?,?,?,?)')
      .bind(now(), id, 'deleted at the person\'s request', why || null, who || 'the person'),
  ]);
  if (hasMeaning(env)) {
    try { await env.VECTORIZE.deleteByIds([id]); } catch (e) { /* the database already forgot; the index catches up on reindex */ }
  }
  return m;
}

export async function markTitle(env, a) {
  const m = await env.DB.prepare('SELECT id FROM memories WHERE id = ?').bind(a.id).first();
  if (!m) throw new Refusal(`I couldn't find memory ${a.id}.`);
  for (const k of ['organizes', 'who_may_review', 'review_signal']) {
    if (!String(a[k] ?? '').trim()) throw new Refusal(`A title needs all four fields; "${k}" is missing.`);
  }
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO titles (memory_id, organizes, who_may_review, review_signal, refound_on, state)
       VALUES (?,?,?,?,?,'alive')
       ON CONFLICT (memory_id) DO UPDATE SET organizes=excluded.organizes,
         who_may_review=excluded.who_may_review, review_signal=excluded.review_signal,
         refound_on=excluded.refound_on, state='alive'`
    ).bind(a.id, a.organizes, a.who_may_review, a.review_signal, a.refound_on ?? null),
    env.DB.prepare('UPDATE memories SET is_title = 1 WHERE id = ?').bind(a.id),
    env.DB.prepare('INSERT INTO ledger (at, memory_id, what, why, decided_by) VALUES (?,?,?,?,?)')
      .bind(now(), a.id, 'marked as a title', a.organizes, a.who || 'the two of us'),
  ]);
}

export async function decideProposal(env, id, state, who) {
  if (!['accepted', 'declined'].includes(state)) throw new Refusal('A proposal is either "accepted" or "declined".');
  const p = await env.DB.prepare("SELECT * FROM proposals WHERE id = ? AND state = 'waiting'").bind(Number(id)).first();
  if (!p) throw new Refusal(`I couldn't find proposal ${id} waiting.`);
  const ops = [env.DB.prepare('UPDATE proposals SET state = ? WHERE id = ?').bind(state, p.id)];
  if (state === 'accepted' && (p.kind === 'raise' || p.kind === 'lower') && p.memory_id && ENERGIES.includes(p.to_energy)) {
    ops.push(env.DB.prepare('UPDATE memories SET energy = ? WHERE id = ?').bind(p.to_energy, p.memory_id));
    ops.push(env.DB.prepare('INSERT INTO ledger (at, memory_id, what, why, decided_by) VALUES (?,?,?,?,?)')
      .bind(now(), p.memory_id, p.kind === 'lower' ? `lowered ${p.from_energy} → ${p.to_energy}` : `raised ${p.from_energy} → ${p.to_energy}`, p.reason, who || 'the person'));
  }
  await env.DB.batch(ops);
  return p;
}
