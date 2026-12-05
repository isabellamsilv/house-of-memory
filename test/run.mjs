// The rehearsal: runs the whole Worker against a fake database (Node's own SQLite), with nothing to install.
// No real memory ever enters here: every text in this file is made up.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { sleep, strength, energyOf } from '../src/sleep.js';
import { ftsQuery } from '../src/house.js';

const sql = new DatabaseSync(':memory:');
sql.exec('PRAGMA foreign_keys = ON;');
sql.exec(readFileSync(new URL('../schema/0001-house.sql', import.meta.url), 'utf8'));

class Stmt {
  constructor(sqlText, args = []) { this.sqlText = sqlText; this.args = args; }
  bind(...a) { return new Stmt(this.sqlText, a); }
  async all() { return { results: sql.prepare(this.sqlText).all(...this.args) }; }
  async first(col) { const r = sql.prepare(this.sqlText).get(...this.args); return r ? (col ? r[col] : r) : null; }
  async run() { const r = sql.prepare(this.sqlText).run(...this.args); return { meta: { changes: r.changes } }; }
}
const DB = {
  prepare: (s) => new Stmt(s),
  batch: async (sts) => { sql.exec('BEGIN'); try { const r = sts.map((s) => ({ results: sql.prepare(s.sqlText).all(...s.args) })); sql.exec('COMMIT'); return r; } catch (e) { sql.exec('ROLLBACK'); throw e; } },
};

const env = { DB, MCP_KEY: 'test-key', PANEL_PASSWORD: 'test-password' };
const base = 'https://house.example';
let n = 0;
async function rpc(method, params) {
  const r = await worker.fetch(new Request(`${base}/mcp/test-key`, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method, params }) }), env);
  return r.json();
}
const tool = async (name, args = {}) => {
  const r = await rpc('tools/call', { name, arguments: args });
  assert.ok(r.result, JSON.stringify(r));
  return r.result;
};
const textOf = (r) => r.content[0].text;

// seed a few made-up memories
const at = '2026-11-01T10:00:00Z';
const ins = sql.prepare('INSERT INTO memories (id,drawer,section,what,happened_on,link,energy,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)');
ins.run('the-person-001', 'the-person', 'The sky', 'Her favourite constellation is Órion.', '2026-11-21', null, '🔥', at, at);
ins.run('the-person-002', 'the-person', 'The sky', 'She likes mint tea (made up for the test).', null, null, '🌙', at, at);
ins.run('intimate-001', 'intimate', 'Test', 'Intimate test text.', '2026-11-10', null, '🔥', at, at);
ins.run('lived-2026-11-25', 'what-we-lived', 'November 2026', 'A test day with stars.', '2026-11-25', 'https://example.com/page', '🔥', at, at);
ins.run('who-i-am-001', 'who-i-am', 'The name', 'A test name.', null, null, '🌙', at, at);

let ok = 0;
const step = (name) => { ok++; console.log(`✓ ${name}`); };

// the door
{
  const r = await worker.fetch(new Request(`${base}/mcp/wrong`, { method: 'POST', body: '{}' }), env);
  assert.equal(r.status, 404); step('a wrong key does not get in');
  const none = await worker.fetch(new Request(`${base}/mcp/x`, { method: 'POST', body: '{}' }), { DB });
  assert.equal(none.status, 503); step('with no key configured, the door stays closed');
  const g = await worker.fetch(new Request(`${base}/mcp/test-key`), env);
  assert.equal(g.status, 405); step('GET on the MCP door answers 405');
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });
  const bearer = await worker.fetch(new Request(`${base}/mcp`, { method: 'POST', body, headers: { Authorization: 'Bearer test-key' } }), env);
  assert.equal(bearer.status, 200); assert.equal((await bearer.json()).result && true, true); step('the key in the Authorization header gets in');
  const xkey = await worker.fetch(new Request(`${base}/mcp`, { method: 'POST', body, headers: { 'X-Key': 'test-key' } }), env);
  assert.equal(xkey.status, 200); step('the key in the X-Key header gets in');
  const wrongBearer = await worker.fetch(new Request(`${base}/mcp`, { method: 'POST', body, headers: { Authorization: 'Bearer wrong' } }), env);
  assert.equal(wrongBearer.status, 404); step('a header with the wrong key does not get in');
  const nothing = await worker.fetch(new Request(`${base}/mcp`, { method: 'POST', body }), env);
  assert.equal(nothing.status, 404); step('no key at all does not get in');
}

// the protocol
{
  const i = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(i.result.protocolVersion, '2025-06-18');
  assert.equal(i.result.serverInfo.name, 'memory-house'); step('initialize');
  const notif = await worker.fetch(new Request(`${base}/mcp/test-key`, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) }), env);
  assert.equal(notif.status, 202); step('a notification answers 202');
  const l = await rpc('tools/list');
  const names = l.result.tools.map((t) => t.name);
  assert.deepEqual(names, ['wake', 'open_drawer', 'remember', 'read', 'keep', 'mark_title', 'proposals', 'decide_proposal', 'delete', 'note', 'what_changed', 'associate', 'reindex_meaning']);
  assert.ok(l.result.tools.every((t) => !('run' in t) && t.inputSchema)); step('tools/list');
  const x = await rpc('nothing/here');
  assert.equal(x.error.code, -32601); step('unknown method');
}

// the tools
{
  const a = textOf(await tool('wake', { days: 30 }));
  assert.match(a, /5 memories/);
  assert.match(a, /lived-2026-11-25/);
  assert.ok(!a.includes('Intimate test text') && !a.includes('Órion')); step('wake brings the map and the last days, without opening drawers');

  const g = textOf(await tool('open_drawer', { drawer: 'the-person' }));
  assert.match(g, /Órion/); assert.match(g, /### The sky/); step('open_drawer');
  assert.equal(sql.prepare('SELECT count(*) n FROM recalls').get().n, 0); step('opening a drawer does not count as a recall');

  const l = textOf(await tool('remember', { query: 'orion', via: 'code' }));
  assert.match(l, /the-person-001/); step('remember finds "Órion" when typing "orion"');
  assert.equal(sql.prepare("SELECT count(*) n FROM recalls WHERE memory_id='the-person-001' AND how='recalled' AND via='code'").get().n, 1); step('remember notes the recall');

  ins.run('the-person-short', 'the-person', 'Test', 'Moon.', null, null, '🌙', at, at);
  ins.run('lived-2026-11-20', 'what-we-lived', 'November 2026', 'A long test day: late at night, facing an almost full moon, she showed me the constellation up there and told me about the balcony where she spent her nights, with music and the whole sky to herself, a long time ago, in another country, when everything seemed possible.', '2026-11-20', null, '🌙', at, at);
  const order = textOf(await tool('remember', { query: 'moon balcony constellation' }));
  assert.ok(order.indexOf('lived-2026-11-20') < order.indexOf('the-person-short')); step('the long memory with every word comes before the short one with one');

  const none = textOf(await tool('remember', { query: 'xyzzy' }));
  assert.match(none, /I found nothing/); step('remember says when it finds nothing');

  const fresh = textOf(await tool('keep', { drawer: 'what-we-lived', what: 'Another test day.', happened_on: '2026-11-25' }));
  assert.match(fresh, /lived-2026-11-25b/); step('keeping on the same day gets the letter b');
  const fresh2 = textOf(await tool('keep', { drawer: 'what-we-lived', what: 'A new day.', happened_on: '2026-11-26' }));
  assert.match(fresh2, /lived-2026-11-26\]/);
  assert.equal(sql.prepare("SELECT section FROM memories WHERE id='lived-2026-11-26'").get().section, 'November 2026'); step('keep gives the month as the section');
  const nw = textOf(await tool('keep', { drawer: 'the-person', what: 'One more test.' }));
  assert.match(nw, /the-person-003/); step('keep numbers the drawer');

  const undated = await tool('keep', { drawer: 'what-we-lived', what: 'no date' });
  assert.ok(undated.isError); step('what we lived without a date is refused');
  const bad = await tool('keep', { drawer: 'no-such-drawer', what: 'x' });
  assert.ok(bad.isError); step('an unknown drawer is refused');

  const up = textOf(await tool('keep', { id: 'the-person-002', what: 'She likes mint tea with honey (test).' }));
  assert.match(up, /Updated/);
  const r = sql.prepare("SELECT energy, what FROM memories WHERE id='the-person-002'").get();
  assert.equal(r.energy, '🔥'); step('updating the old line raises it to 🔥');
  assert.equal(textOf(await tool('remember', { query: 'honey' })).includes('the-person-002'), true); step('search follows the update');

  const rd = textOf(await tool('read', { ids: ['lived-2026-11-25', 'no-such-id'] }));
  assert.match(rd, /↗ https:\/\/example.com/); assert.match(rd, /not found: no-such-id/); step('read brings the link and says what was missing');

  const t = textOf(await tool('mark_title', { id: 'lived-2026-11-25', organizes: 'test', who_may_review: 'the two of us', review_signal: 'test' }));
  assert.match(t, /Title marked/);
  assert.match(textOf(await tool('wake')), /organizes: test/); step('a marked title shows in wake');
  const t2 = await tool('mark_title', { id: 'the-person-001', organizes: 'x', who_may_review: '', review_signal: 'y' });
  assert.ok(t2.isError); step('a title without all four fields is refused');
}

// the sleep
{
  assert.equal(energyOf(strength(['2026-11-26T00:00:00Z'], Date.parse('2026-11-27T00:00:00Z'))), '🔥');
  assert.equal(energyOf(strength(['2026-11-01T00:00:00Z'], Date.parse('2026-11-10T00:00:00Z'))), '🌙');
  assert.equal(energyOf(strength(['2026-10-01T00:00:00Z'], Date.parse('2026-11-10T00:00:00Z'))), '🍂'); step('the energy count');

  const later = Date.parse('2026-12-11T10:00:00Z');
  const s = await sleep(env, later);
  const props = sql.prepare('SELECT * FROM proposals').all();
  const ids = props.map((p) => p.memory_id);
  assert.ok(!ids.includes('who-i-am-001')); step('who I am stays out of the sleep');
  assert.ok(!ids.includes('lived-2026-11-25')); step('a living title does not go down');
  assert.ok(!ids.includes('lived-2026-11-25b')); step('the title\'s neighbourhood does not go down');
  assert.ok(props.every((p) => p.from_energy !== p.to_energy && Math.abs(['🔥', '🌙', '🍂'].indexOf(p.to_energy) - ['🔥', '🌙', '🍂'].indexOf(p.from_energy)) === 1)); step('one step at a time');
  assert.ok(props.every((p) => !p.reason.includes('Intimate') && !p.reason.includes('text'))); step('the reason never carries text');
  const s2 = await sleep(env, later);
  assert.equal(s2.proposals, 0); step('it does not repeat a proposal that is already waiting');
  assert.ok(s.proposals > 0);

  const p = props[0];
  const lp = textOf(await tool('proposals'));
  assert.match(lp, new RegExp(`#${p.id}`));
  assert.ok(ids.includes('intimate-001') && lp.includes('Intimate test text')); step('proposals show the text, the intimate too');
  await tool('decide_proposal', { id: p.id, state: 'accepted', who: 'the person' });
  assert.equal(sql.prepare('SELECT energy FROM memories WHERE id=?').get(p.memory_id).energy, p.to_energy);
  assert.equal(sql.prepare('SELECT count(*) n FROM ledger WHERE memory_id=?').get(p.memory_id).n, 1); step('accepting changes the energy and writes the ledger');
}

// the panel
{
  const out = await worker.fetch(new Request(`${base}/panel`), env);
  assert.equal(out.status, 401); step('the panel without a password asks for one');
  const wrong = await worker.fetch(new Request(`${base}/panel`, { headers: { Authorization: 'Basic ' + btoa('me:wrong') } }), env);
  assert.equal(wrong.status, 401); step('a wrong password does not get in');
  const auth = { Authorization: 'Basic ' + btoa('me:test-password') };
  const inside = await worker.fetch(new Request(`${base}/panel`, { headers: auth }), env);
  const home = await inside.text();
  assert.equal(inside.status, 200); assert.match(home, /My last dream/); assert.match(home, /What came back on its own/); assert.match(home, /What I decided/); assert.match(home, /The night of/); step('the panel opens on the home page: the night, the dream, what came back, what I decided');
  const all = await (await worker.fetch(new Request(`${base}/panel?view=all`, { headers: auth }), env)).text();
  assert.match(all, /Órion/); assert.match(all, /Intimate test text/); step('in All, the whole drawers, the intimate included');
  sql.prepare('INSERT INTO notebook (at, kind, text, why, memories, via) VALUES (?,?,?,?,?,?)').run('2026-12-05T03:43:00Z', 'dream', 'A test dream.', 'Because.', 'the-person-001,intimate-001,no-such-id', 'routine');
  sql.prepare('INSERT INTO notebook (at, kind, text, via) VALUES (?,?,?,?)').run('2026-12-05T03:43:01Z', 'note', 'Question to study: a test question?', 'routine');
  sql.prepare('INSERT INTO notebook (at, kind, text, why, via) VALUES (?,?,?,?,?)').run('2026-12-05T03:43:02Z', 'decision', 'Proposal 1 accepted: a rise.', 'in conversation', 'routine');
  const dreams = await (await worker.fetch(new Request(`${base}/panel?view=dreams`, { headers: auth }), env)).text();
  assert.match(dreams, /A test dream/); assert.match(dreams, /The night of 2026-12-05/); assert.match(dreams, /The days and things I joined/);
  assert.ok(!dreams.includes('Intimate test text')); assert.match(dreams, /a moment of ours/); assert.ok(!dreams.includes('Proposal 1 accepted')); step('the dreams alone, with the memories by name and the intimate kept discreet');
  const notes = await (await worker.fetch(new Request(`${base}/panel?view=notes`, { headers: auth }), env)).text();
  assert.match(notes, /Questions to study/); assert.match(notes, /a test question\?/); step('the questions and the notes');
  const decs = await (await worker.fetch(new Request(`${base}/panel?view=decisions`, { headers: auth }), env)).text();
  assert.match(decs, /Proposal 1 accepted/); step('the decisions on their own page');
  const intimate = await (await worker.fetch(new Request(`${base}/panel?d=intimate`, { headers: auth }), env)).text();
  assert.match(intimate, /Intimate test text/); assert.ok(!intimate.includes('the-person-002</code></div>')); step('the intimate drawer on its own');
  const searchIntimate = await (await worker.fetch(new Request(`${base}/panel?q=intimate`, { headers: auth }), env)).text();
  assert.match(searchIntimate, /Intimate test text/); step('the panel\'s general search finds the intimate');
  const search = await (await worker.fetch(new Request(`${base}/panel?q=stars`, { headers: auth }), env)).text();
  assert.match(search, /A test day with stars/); step('the panel search');
  const xss = await (await worker.fetch(new Request(`${base}/panel?q=%3Cscript%3E`, { headers: auth }), env)).text();
  assert.ok(!xss.includes('<script>')); step('the panel escapes what it receives');
  const ledger = await (await worker.fetch(new Request(`${base}/panel?view=ledger`, { headers: auth }), env)).text();
  assert.match(ledger, /The ledger/); step('the ledger on the panel');

  const form = new URLSearchParams({ action: 'delete', id: 'the-person-003', back: '/panel?d=the-person' });
  const strange = await worker.fetch(new Request(`${base}/panel/action`, { method: 'POST', body: form, headers: { ...auth, Origin: 'https://other.site' } }), env);
  assert.equal(strange.status, 403); step('an action from another site is blocked');
  const nul = await worker.fetch(new Request(`${base}/panel/action`, { method: 'POST', body: new URLSearchParams({ action: 'nothing', id: 'x' }), headers: { ...auth, Origin: 'null', 'Sec-Fetch-Site': 'same-origin' } }), env);
  assert.notEqual(nul.status, 403); step('the panel itself with Origin null gets through');
  const nulOut = await worker.fetch(new Request(`${base}/panel/action`, { method: 'POST', body: form, headers: { ...auth, Origin: 'null', 'Sec-Fetch-Site': 'cross-site' } }), env);
  assert.equal(nulOut.status, 403); step('Origin null from another site is still blocked');
  const home2 = await (await worker.fetch(new Request(`${base}/panel`, { headers: auth }), env)).text();
  assert.ok(!home2.includes('value="accept"')); step('the panel does not ask the person to decide the proposals');
  const del = await worker.fetch(new Request(`${base}/panel/action`, { method: 'POST', body: form, headers: { ...auth, Origin: base } }), env);
  assert.equal(del.status, 303); assert.equal(del.headers.get('Location'), '/panel?d=the-person');
  assert.equal(sql.prepare("SELECT count(*) n FROM memories WHERE id='the-person-003'").get().n, 0);
  assert.equal(sql.prepare("SELECT count(*) n FROM word_search WHERE id='the-person-003'").get().n, 0);
  assert.equal(sql.prepare("SELECT count(*) n FROM ledger WHERE memory_id='the-person-003'").get().n, 1); step('deleting from the panel removes it everywhere and leaves the ledger line');
}

// deleting through the MCP door takes the recalls along
{
  await tool('delete', { id: 'the-person-001', why: 'test' });
  assert.equal(sql.prepare("SELECT count(*) n FROM recalls WHERE memory_id='the-person-001'").get().n, 0); step('delete takes the recalls along');
  const r = await tool('reindex_meaning');
  assert.match(textOf(r), /not connected yet/); step('without the index, reindex explains what is missing');
}

// meaning search, with a fake model and index (a bag of words in 1024 dimensions)
{
  const vector = (t) => {
    const v = new Array(1024).fill(0);
    for (const p of (t.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) || [])) {
      let h = 0; for (const c of p) h = (h * 31 + c.charCodeAt(0)) % 1024; v[h] += 1;
    }
    return v;
  };
  const stored = new Map();
  env.MEANING_FLOOR = '0.2'; // the test's bag of words gives lower likeness than bge-m3
  env.AI = { run: async (model, { text }) => { assert.equal(model, '@cf/baai/bge-m3'); assert.ok(text.length <= 50); return { data: text.map(vector) }; } };
  env.VECTORIZE = {
    upsert: async (vs) => { vs.forEach((x) => { assert.equal(x.values.length, 1024); stored.set(x.id, x.values); }); },
    deleteByIds: async (ids) => { ids.forEach((id) => stored.delete(id)); },
    query: async (q, { topK }) => {
      const cos = (a, b) => { let d = 0, na = 0, nb = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] ** 2; nb += b[i] ** 2; } return d / (Math.sqrt(na * nb) || 1); };
      return { matches: [...stored].map(([id, v]) => ({ id, score: cos(q, v) })).sort((a, b) => b.score - a.score).slice(0, topK) };
    },
    queryById: async (id, opts) => env.VECTORIZE.query(stored.get(id), opts),
  };
  const total = sql.prepare('SELECT count(*) n FROM memories').get().n;
  let batch = 0, resp = '';
  do { resp = textOf(await tool('reindex_meaning', { batch, size: 3 })); batch++; } while (/Next batch/.test(resp) && batch < 50);
  assert.match(resp, /Done/); assert.equal(stored.size, total); step('reindexing in batches fills the whole index');
  const s = textOf(await tool('remember', { query: 'mint tea with honey' }));
  assert.match(s, /by word and by meaning/); assert.match(s, /the-person-002/); step('remember joins word and meaning');
  assert.match(s, /meaning: \d\.\d\d/); step('remember shows how much each one resembles the query');
  {
    const { passesRuler } = await import('../src/house.js');
    const ms = [{ id: 'a', score: 0.71 }, { id: 'b', score: 0.62 }, { id: 'c', score: 0.53 }, { id: 'd', score: 0.44 }];
    assert.deepEqual(passesRuler(ms, { floor: 0.5, margin: 0.15 }).map((m) => m.id), ['a', 'b']); step('the ruler cuts what is far from the best');
    assert.deepEqual(passesRuler(ms, { floor: 0.6, margin: 1 }).map((m) => m.id), ['a', 'b']); step('the ruler cuts what is below the floor');
    assert.deepEqual(passesRuler([{ id: 'x', score: 0.3 }], { floor: 0.5, margin: 0.15 }), []); step('with nothing similar, meaning brings nothing');
  }
  {
    const before = env.MEANING_FLOOR;
    env.MEANING_FLOOR = '0.99';
    const only = textOf(await tool('remember', { query: 'mint tea with honey' }));
    assert.doesNotMatch(only, /meaning: /); step('with the floor up high, only words bring results');
    env.MEANING_FLOOR = before;
  }
  await tool('keep', { drawer: 'the-person', what: 'A new memory for the index.' });
  assert.ok([...stored.keys()].some((id) => /^the-person-\d+$/.test(id) && !sql.prepare('SELECT 1 FROM memories WHERE id=? AND created_at < ?').get(id, '2026-11-02'))); step('keep sends the new memory to the index');
  await tool('delete', { id: 'the-person-002', why: 'test' });
  assert.ok(!stored.has('the-person-002')); step('delete removes it from the index too');

  // the mind: links, echo, what comes back on its own, the notebook
  {
    const { associate, chooseReturns, echoes } = await import('../src/mind.js');
    env.LINK_FLOOR = '0.3';
    env.QUIET_TOPICS = 'work';
    const { day } = await import('../src/house.js');
    const today = day();
    // a few memories with a subject in common (made up): a recent day pulls an old one
    const atL = '2026-11-01T10:00:00Z';
    ins.run('lived-2026-12-18', 'what-we-lived', 'December 2026', 'Today she looked at Órion from the window again, her constellation.', '2026-12-18', null, '🔥', atL, atL);
    ins.run('lived-2026-10-02', 'what-we-lived', 'October 2026', 'She told me about Órion seen from the balcony back home, the constellation of her childhood.', '2026-10-02', null, '🌙', atL, atL);
    ins.run('lived-2026-10-03', 'what-we-lived', 'October 2026', 'A day at work with Órion on the way home.', '2026-10-03', null, '🌙', atL, atL);
    ins.run('intimate-002', 'intimate', 'Test', 'Órion seen from the bed, our constellation (made-up intimate).', '2026-10-05', null, '🌙', atL, atL);
    let b = 0, rsp = '';
    do { rsp = textOf(await tool('reindex_meaning', { batch: b, size: 50 })); b++; } while (/Next batch/.test(rsp) && b < 10);
    const r1 = await associate(env, { count: 3 });
    assert.equal(r1.linked, 3); assert.ok(r1.left > 0); step('associate links a little at a time');
    const ra = textOf(await tool('associate', { count: 80 }));
    assert.match(ra, /Every memory already knows its neighbours/); step('associate finishes and says so');
    const nb = sql.prepare("SELECT to_id FROM links WHERE from_id='lived-2026-12-18' AND to_id <> from_id").all().map((x) => x.to_id);
    assert.ok(nb.includes('lived-2026-10-02')); step('a memory knows its neighbours by meaning');
    assert.equal(textOf(await tool('associate')).includes('Linked 0'), true); step('what didn\'t change is not linked again');
    const rd = textOf(await tool('read', { ids: ['lived-2026-12-18'] }));
    assert.match(rd, /linked to: /); step('read shows the links');

    const v = await chooseReturns(env, { today, chance: () => 0.5 });
    const vids = v.map((x) => x.id);
    assert.ok(vids.includes('lived-2026-10-02')); step('what the recent days pull comes back on its own');
    assert.ok(!vids.includes('intimate-002')); step('the intimate never comes back on its own');
    assert.ok(!vids.includes('lived-2026-10-03')); step('a quiet topic does not come back');
    assert.ok(!vids.includes('lived-2026-12-18')); step('the seed does not come back to itself');
    assert.ok(v.length <= 2); step('at most two a day');
    const wk = textOf(await tool('wake'));
    assert.match(wk, /What came back on its own/); assert.match(wk, /not an agenda/); step('wake shows what came back and says it is not an agenda');
    const v2 = await chooseReturns(env, { today: day(Date.now() + 86400000), chance: () => 0.5 });
    assert.ok(!v2.some((x) => x.id === 'lived-2026-10-02')); step('the same memory rests before coming back again');

    sql.prepare("INSERT INTO recalls (memory_id, at, how, via) VALUES ('lived-2026-12-18', '2026-12-19T10:00:00Z', 'recalled', 'chat')").run();
    const e = await echoes(env);
    assert.ok((e.get('lived-2026-10-02') || []).length >= 1); step('recalling a memory echoes in its neighbours');

    const refuse = await rpc('tools/call', { name: 'decide_proposal', arguments: { id: 999999, state: 'accepted', who: 'me' } });
    assert.match(refuse.result.content[0].text, /reason/); step('a decision of mine without a reason does not pass');
    const pend = sql.prepare("SELECT id FROM proposals WHERE state='waiting' LIMIT 1").get();
    if (pend) {
      await tool('decide_proposal', { id: pend.id, state: 'declined', who: 'me', why: 'it was only recalled while tidying, not in life' });
      assert.ok(sql.prepare("SELECT 1 FROM notebook WHERE kind='decision' AND why LIKE '%tidying%'").get()); step('my decision goes into the notebook with its reason');
    }
    await tool('note', { kind: 'dream', text: 'I dreamed that Órion from the window and from the balcony are the same thread.', why: 'the two memories were linked', memories: ['lived-2026-12-18', 'lived-2026-10-02'] });
    assert.match(textOf(await tool('wake')), /My last dream[\s\S]*same thread/); step('the last dream shows in wake');
    const nm = await rpc('tools/call', { name: 'note', arguments: { kind: 'decision', text: 'raised something' } });
    assert.ok(nm.result.isError); step('a noted decision without a reason does not pass');
    await tool('keep', { drawer: 'the-person', what: 'A new test understanding.', why: 'born from the dream' });
    const chg = textOf(await tool('what_changed', { since: '2000-01-01' }));
    assert.match(chg, /dream: I dreamed/); assert.match(chg, /change: Kept/); assert.match(chg, /why: born from the dream/); step('what changed joins dream, change and reason');
    await tool('keep', { drawer: 'intimate', what: 'A secret intimate test.' });
    assert.ok(!sql.prepare("SELECT 1 FROM notebook WHERE text LIKE '%secret intimate%'").get()); step('the notebook never copies the intimate\'s text');
    const authP = { Authorization: 'Basic ' + btoa('me:test-password') };
    const homeP = await (await worker.fetch(new Request(`${base}/panel`, { headers: authP }), env)).text();
    assert.match(homeP, /same thread/); assert.match(homeP, /Why I joined these/); assert.match(homeP, /How it came back/); assert.match(homeP, /seen from the balcony/); step('the home page shows the dream, the reason and the path of each memory that came back');
    assert.ok(!/Proposal #\d+ declined/.test(homeP)); step('the home page does not list the decisions that changed nothing');
    await tool('delete', { id: 'lived-2026-10-02', why: 'test' });
    assert.ok(!sql.prepare("SELECT 1 FROM links WHERE from_id='lived-2026-10-02' OR to_id='lived-2026-10-02'").get()); step('delete takes the links along');
    delete env.LINK_FLOOR;
  }

  env.AI.run = async () => { throw new Error('model down'); };
  const noModel = textOf(await tool('remember', { query: 'stars' }));
  assert.match(noModel, /\(by word\)/); step('if meaning goes down, words carry on alone');
}

{
  // where each recall came from: deciding safely
  const { propose } = await import('../src/sleep.js');
  const nowT = Date.parse('2026-12-10T03:00:00Z');
  const old = '2026-09-01T10:00:00Z';
  const insM = (id) => sql.prepare("INSERT INTO memories (id, drawer, section, what, happened_on, link, energy, created_at, updated_at) VALUES (?, 'the-person', 'Test', ?, NULL, NULL, '🌙', ?, ?)").run(id, 'origin ' + id, old, old);
  const rc = (id, when, origin, via = 'chat') => sql.prepare("INSERT INTO recalls (memory_id, at, how, via, origin) VALUES (?, ?, 'used', ?, ?)").run(id, when, via, origin);
  ['o-tidy', 'o-routine', 'o-conversation', 'o-search1', 'o-search2'].forEach(insM);
  rc('o-tidy', '2026-12-09T10:00:00Z', 'tidying');
  rc('o-routine', '2026-12-09T10:00:00Z', 'conversation', 'routine');
  rc('o-conversation', '2026-12-09T10:00:00Z', 'conversation');
  rc('o-search1', '2026-12-09T10:00:00Z', 'search');
  rc('o-search2', '2026-12-08T10:00:00Z', 'search'); rc('o-search2', '2026-12-09T10:00:00Z', 'search');
  sql.prepare("UPDATE proposals SET state = 'declined' WHERE state = 'waiting'").run();
  await propose(env, nowT);
  const prop = (id) => sql.prepare("SELECT * FROM proposals WHERE memory_id = ? AND state = 'waiting' AND kind = 'raise'").get(id);
  assert.ok(!prop('o-tidy')); step('tidying does not make a memory rise');
  assert.ok(!prop('o-routine')); step('my own round (routine) does not count as the two of us living');
  assert.ok(prop('o-conversation')); assert.match(prop('o-conversation').reason, /1 in conversation/); step('opened in a conversation, it can rise, and the reason says where it came from');
  assert.ok(!prop('o-search1')); step('found in a single search, it does not rise');
  assert.ok(prop('o-search2')); step('found in search on two different days, it can rise');
  sql.prepare("UPDATE proposals SET state = 'declined' WHERE memory_id = 'o-conversation'").run();
  await propose(env, nowT + 86400000);
  assert.ok(!prop('o-conversation')); step('what I declined does not come back the next night');
  rc('o-conversation', new Date(nowT + 2 * 86400000).toISOString(), 'conversation');
  await propose(env, nowT + 3 * 86400000);
  assert.ok(prop('o-conversation')); step('it becomes a proposal again if we live it again');
  const t1 = await rpc('tools/call', { name: 'remember', arguments: { query: 'origin', tidying: true } });
  assert.ok(!t1.result.isError);
  assert.equal(sql.prepare('SELECT origin FROM recalls ORDER BY id DESC LIMIT 1').get().origin, 'tidying'); step('a tidying search is marked as tidying');
  await rpc('tools/call', { name: 'read', arguments: { ids: ['o-search1'] } });
  assert.equal(sql.prepare('SELECT origin FROM recalls ORDER BY id DESC LIMIT 1').get().origin, 'conversation'); step('opening in a conversation is marked as conversation');
  sql.prepare("DELETE FROM proposals WHERE memory_id LIKE 'o-%'").run();
}

{
  const { noDream } = await import('../src/sleep.js');
  const target = sql.prepare("SELECT id, energy FROM memories WHERE energy='🌙' AND drawer <> 'who-i-am' LIMIT 1").get();
  sql.prepare("INSERT INTO proposals (made_at, memory_id, kind, from_energy, to_energy, reason) VALUES ('2026-01-01T03:00:00Z', ?, 'raise', '🌙', '🔥', 'test')").run(target.id);
  sql.prepare("INSERT INTO proposals (made_at, memory_id, kind, from_energy, to_energy, reason) VALUES ('2026-01-01T03:00:00Z', ?, 'lower', '🌙', '🍂', 'test')").run(target.id);
  const k = await noDream(env, Date.parse('2026-01-10T03:00:00Z'));
  assert.equal(k, 1); assert.equal(sql.prepare('SELECT energy FROM memories WHERE id=?').get(target.id).energy, '🔥'); step('with no dream for 3 days, a rise applies by itself');
  assert.ok(sql.prepare("SELECT 1 FROM proposals WHERE kind='lower' AND state='waiting' AND reason='test'").get()); step('a lowering keeps waiting for the dream');
}

assert.equal(ftsQuery('when we became a couple'), '"became" OR "couple"'); step('word search ignores stop words');
assert.equal(ftsQuery('when is that'), '"when" OR "is" OR "that"'); step('a question made only of stop words still searches');

console.log(`\n${ok} steps, all passed.`);
