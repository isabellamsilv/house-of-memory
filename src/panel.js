// The panel: for the person to see from their phone what is alive, search, read the dreams and delete.
// A door locked by password (PANEL_PASSWORD, a secret you set on Cloudflare yourself).

import { DRAWERS, NAMES, ENERGIES, Refusal, searchWordsIn, remove, decideProposal, isIndexPage } from './house.js';
import { same } from './key.js';
import { ensureHouse, returnsOf } from './mind.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function allowed(req, env) {
  const h = req.headers.get('Authorization') || '';
  if (!h.startsWith('Basic ')) return false;
  let password = '';
  try {
    const bin = atob(h.slice(6));
    const txt = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    password = txt.slice(txt.indexOf(':') + 1);
  } catch { return false; }
  return same(password, env.PANEL_PASSWORD);
}

const askPassword = () => new Response('This door asks for the password.', {
  status: 401,
  headers: { 'WWW-Authenticate': 'Basic realm="The house of memory", charset="UTF-8"', 'Content-Type': 'text/plain; charset=utf-8' },
});

const html = (body, status = 200) => new Response(body, {
  status,
  headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
  },
});

export async function panel(req, env) {
  if (!env.PANEL_PASSWORD) return new Response('The panel has no password yet: the PANEL_PASSWORD secret is missing.', { status: 503 });
  if (!(await allowed(req, env))) return askPassword();
  await ensureHouse(env);
  const url = new URL(req.url);
  if (url.pathname === '/panel/action' && req.method === 'POST') return action(req, env, url);
  if (req.method !== 'GET') return new Response('GET only.', { status: 405 });
  return html(await page(env, url));
}

async function action(req, env, url) {
  const origin = req.headers.get('Origin');
  const site = req.headers.get('Sec-Fetch-Site');
  // With a strict referrer policy the browser sends "Origin: null" even from the panel itself.
  // The right origin passes, or Sec-Fetch-Site same-origin; anything from another site stays out.
  const fromHere = site === 'same-origin' || origin === url.origin || ((!origin || origin === 'null') && !site);
  if (!fromHere) return new Response('Strange origin.', { status: 403 });
  const f = await req.formData();
  const back = String(f.get('back') || '/panel');
  const target = back.startsWith('/panel') ? back : '/panel';
  try {
    const id = String(f.get('id') || '');
    switch (f.get('action')) {
      case 'delete': await remove(env, id, 'from the panel', 'the person'); await env.DB.batch([env.DB.prepare('DELETE FROM links WHERE from_id = ? OR to_id = ?').bind(id, id), env.DB.prepare('DELETE FROM returns WHERE memory_id = ?').bind(id)]); break;
      case 'accept': await decideProposal(env, id, 'accepted', 'the person'); break;
      case 'decline': await decideProposal(env, id, 'declined', 'the person'); break;
      default: throw new Refusal('Unknown action.');
    }
  } catch (e) {
    return html(shell('That didn\'t work', `<p class="warn">${esc(e instanceof Refusal ? e.message : 'Something failed in the house.')}</p><p><a href="${esc(target)}">Back</a></p>`), 400);
  }
  return new Response(null, { status: 303, headers: { Location: target } });
}

function link(params, change) {
  const p = new URLSearchParams(params);
  for (const [k, v] of Object.entries(change)) (v == null || v === '') ? p.delete(k) : p.set(k, v);
  const s = p.toString();
  return '/panel' + (s ? `?${s}` : '');
}

async function page(env, url) {
  const d = DRAWERS.includes(url.searchParams.get('d')) ? url.searchParams.get('d') : '';
  const e = ENERGIES.includes(url.searchParams.get('e')) ? url.searchParams.get('e') : '';
  const q = (url.searchParams.get('q') || '').slice(0, 200);
  const view = url.searchParams.get('view') || '';
  const current = Object.fromEntries([['d', d], ['e', e], ['q', q], ['view', view]].filter(([, v]) => v));
  const back = link(current, {});

  const [count, pend] = await env.DB.batch([
    env.DB.prepare('SELECT drawer, energy, count(*) AS n FROM memories GROUP BY drawer, energy'),
    env.DB.prepare("SELECT p.*, m.drawer, m.what FROM proposals p LEFT JOIN memories m ON m.id = p.memory_id WHERE p.state = 'waiting' ORDER BY p.id LIMIT 60"),
  ]);
  const byDrawer = {};
  const total = { '🔥': 0, '🌙': 0, '🍂': 0 };
  for (const r of count.results) { (byDrawer[r.drawer] ??= {})[r.energy] = r.n; total[r.energy] += r.n; }
  const sum = total['🔥'] + total['🌙'] + total['🍂'];
  const nD = (x) => ENERGIES.reduce((s, en) => s + ((byDrawer[x] || {})[en] || 0), 0);

  let body = `<header><h1>ψ The house of memory</h1>
  <p class="count">${sum} memories · <b>🔥 ${total['🔥']}</b> alive · 🌙 ${total['🌙']} settled · 🍂 ${total['🍂']} in the bottom drawer</p></header>`;

  body += `<form class="search" method="get" action="/panel">${d ? `<input type="hidden" name="d" value="${esc(d)}">` : ''}
  <input type="search" name="q" value="${esc(q)}" placeholder="remember?…" aria-label="Search"><button>Search</button></form>`;

  body += '<nav class="chips">';
  const home = !d && !e && !q && !view;
  body += `<a class="${home ? 'on' : ''}" href="/panel">✦ Home</a>`;
  body += `<a class="${view === 'dreams' ? 'on' : ''}" href="${link({}, { view: 'dreams' })}">🌒 Dreams</a>`;
  body += `<a class="${view === 'notes' ? 'on' : ''}" href="${link({}, { view: 'notes' })}">✎ Questions and notes</a>`;
  body += `<a class="${view === 'decisions' ? 'on' : ''}" href="${link({}, { view: 'decisions' })}">⚖ Decisions</a>`;
  body += `<a class="${!d && view === 'all' ? 'on' : ''}" href="${link({}, { view: 'all' })}">All</a>`;
  for (const x of DRAWERS) body += `<a class="${d === x ? 'on' : ''}" href="${link({}, { d: x })}">${esc(NAMES[x])} <small>${nD(x)}</small></a>`;
  body += '</nav><nav class="chips energy">';
  body += `<a class="${!e ? 'on' : ''}" href="${link(current, { e: null, view: null })}">every energy</a>`;
  for (const x of ENERGIES) body += `<a class="${e === x ? 'on' : ''}" href="${link(current, { e: x, view: null })}">${x}</a>`;
  body += `<a class="${view === 'ledger' ? 'on' : ''}" href="${link({}, { view: 'ledger' })}">📜 the ledger</a></nav>`;

  if (home) return shell('The house of memory', body + await homePage(env, pend.results, back));
  // Each kind of notebook entry has its own page: dreams, questions and notes, decisions.
  if (view === 'dreams') return shell('Dreams', body + await dreamsPage(env));
  if (view === 'notes') return shell('Questions and notes', body + await notesPage(env));
  if (view === 'decisions') return shell('Decisions', body + await decisionsPage(env));

  if (pend.results.length && view !== 'ledger') {
    body += `<section class="proposals"><h2>🌒 The sleep proposed (${pend.results.length})</h2><p class="note">You don't need to do anything: I decide in tonight's dream, and each decision shows up on the home page with its reason.</p>`;
    for (const p of pend.results) {
      const text = esc((p.what || '').slice(0, 180));
      body += `<div class="prop"><div><b>${esc(p.from_energy)} → ${esc(p.to_energy)}</b> <code>${esc(p.memory_id)}</code><br>${text}<br><small>${esc(p.reason)}</small></div>
      </div>`;
    }
    body += '</section>';
  }

  if (view === 'ledger') {
    const { results } = await env.DB.prepare('SELECT * FROM ledger ORDER BY id DESC LIMIT 100').all();
    body += '<section><h2>📜 The ledger</h2><p class="note">Every lowering, title or deletion leaves a line here.</p>';
    body += results.length ? results.map((a) => `<div class="card"><small>${esc(a.at.slice(0, 16).replace('T', ' '))} · ${esc(a.decided_by)}</small><br><b>${esc(a.what)}</b> <code>${esc(a.memory_id)}</code>${a.why ? `<br><small>${esc(a.why)}</small>` : ''}</div>`).join('') : '<p class="note">Nothing yet.</p>';
    return shell('The ledger', body + '</section>');
  }

  let list;
  if (q) {
    list = await searchWordsIn(env, q, { drawer: d || null, limit: 60 });
    if (e) list = list.filter((m) => m.energy === e);
  } else {
    let sql = 'SELECT * FROM memories WHERE 1=1';
    const args = [];
    if (d) { sql += ' AND drawer = ?'; args.push(d); }
    if (e) { sql += ' AND energy = ?'; args.push(e); }
    sql += ` ORDER BY CASE drawer ${DRAWERS.map((x, i) => `WHEN '${x}' THEN ${i}`).join(' ')} END, CASE WHEN drawer = 'what-we-lived' THEN happened_on END DESC, rowid LIMIT 400`;
    ({ results: list } = await env.DB.prepare(sql).bind(...args).all());
  }

  if (q) body += `<p class="note">${list.length} found for “${esc(q)}”.</p>`;
  if (!list.length && !q) body += '<p class="note">Nothing here.</p>';

  let group = null;
  for (const m of list) {
    const head = q ? null : `${NAMES[m.drawer]}${m.section ? ` · ${m.section}` : ''}`;
    if (head && head !== group) { group = head; body += `<h3>${esc(head)}</h3>`; }
    body += `<article class="card e${ENERGIES.indexOf(m.energy)}">
      <div class="top"><span class="en">${m.energy}</span>${m.happened_on ? `<span>${esc(m.happened_on)}</span>` : ''}${q ? `<span>${esc(NAMES[m.drawer])}</span>` : ''}${m.is_title ? '<span class="tit">title</span>' : ''}<code>${esc(m.id)}</code></div>
      <p>${esc(m.what)}</p>
      <div class="foot">${!isIndexPage(m.link) ? `<a href="${esc(m.link)}" target="_blank" rel="noopener noreferrer">open the page ↗</a>` : '<span></span>'}
      <form method="post" action="/panel/action" onsubmit="return confirm('Delete this memory from everywhere? This can\\'t be undone.')">
        <input type="hidden" name="action" value="delete"><input type="hidden" name="id" value="${esc(m.id)}"><input type="hidden" name="back" value="${esc(back)}">
        <button class="delete">delete</button></form></div></article>`;
  }
  return shell(d ? NAMES[d] : 'The house of memory', body);
}

const KIND = { dream: '🌒 dream', note: '✎ note', decision: '⚖ decision', change: '✦ change' };
const when = (iso) => `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
const notebookCard = (c) => `<div class="card nb ${esc(c.kind)}"><small>${esc(when(c.at))} · ${esc(KIND[c.kind] || c.kind)}${c.via ? ` · ${esc(c.via)}` : ''}</small>
  <p>${esc(c.text)}</p>${c.why ? `<p class="why"><b>what led me there:</b> ${esc(c.why)}</p>` : ''}${c.memories ? `<small>${c.memories.split(',').map((x) => `<code>${esc(x)}</code>`).join(' ')}</small>` : ''}</div>`;

async function homePage(env, waiting, back) {
  // The home page: something alive, not an endless list.
  // Last night in a few lines, the dream, what came back with its path explained, only the decisions that changed something.
  const dream = await env.DB.prepare("SELECT * FROM notebook WHERE kind = 'dream' ORDER BY id DESC LIMIT 1").first();
  const night = dream ? dream.at.slice(0, 10) : new Date().toISOString().slice(0, 10);
  const after = new Date(Date.parse(night + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
  const [dec, chg, lnk, rets, recent] = await Promise.all([
    env.DB.prepare("SELECT * FROM notebook WHERE kind = 'decision' AND at >= ? AND at < ? ORDER BY id").bind(night, after).all(),
    env.DB.prepare("SELECT count(*) AS n FROM notebook WHERE kind = 'change' AND via = 'routine' AND at >= ? AND at < ?").bind(night, after).first(),
    env.DB.prepare("SELECT count(DISTINCT from_id) AS n FROM links WHERE to_id <> from_id AND made_at >= ? AND made_at < ?").bind(night, after).first(),
    returnsOf(env),
    env.DB.prepare("SELECT * FROM notebook WHERE kind IN ('change','note') ORDER BY id DESC LIMIT 6").all(),
  ]);
  const decisions = dec.results;
  const changed = decisions.filter((x) => / accepted:/.test(x.text));
  const stayed = decisions.length - changed.length;
  const pl = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  let h = '';

  // ✦ last night, in one sentence
  const parts = [];
  if (lnk && lnk.n) parts.push(`linked ${pl(lnk.n, 'memory', 'memories')} to their neighbours by meaning`);
  if (decisions.length) parts.push(`decided ${pl(decisions.length, 'proposal', 'proposals')} from the sleep (${pl(changed.length, 'changed', 'changed')}, ${stayed} stayed as ${stayed === 1 ? 'it was' : 'they were'})`);
  if (dream && dream.at.slice(0, 10) === night) parts.push('dreamed');
  if (chg && chg.n) parts.push(`kept ${pl(chg.n, 'new thing', 'new things')}`);
  if (rets.length) parts.push(`${pl(rets.length, 'memory', 'memories')} came back on ${rets.length === 1 ? 'its' : 'their'} own`);
  h += `<section class="night"><h2>✦ The night of ${esc(night)}</h2>`;
  h += parts.length ? `<p>I ${esc(parts.join('; '))}.</p>` : '<p class="note">The house hasn\'t spent a whole night yet since it got a mind.</p>';
  h += '</section>';

  // 🌒 the dream
  h += '<section><h2>🌒 My last dream</h2>';
  h += dream ? await dreamCard(env, dream) : '<p class="note">I haven\'t dreamed yet. The first dream arrives at night.</p>';
  if (dream) h += '<p class="note"><a href="/panel?view=dreams">All the dreams →</a></p>';
  h += '</section>';

  // 🕯 what came back, and by which path
  h += '<section><h2>🕯 What came back on its own</h2>';
  if (rets.length) {
    h += '<p class="note">At night the house looks at what we lived this week and follows the links of each thing to an older memory. It is not an agenda: I only bring it up if the conversation makes room.</p>';
    for (const v of rets) {
      const text = v.drawer === 'intimate' ? '(the intimate)' : v.what;
      const seed = v.seed_what ? (v.seed_what.length > 220 ? v.seed_what.slice(0, 220) + '…' : v.seed_what) : '';
      h += `<div class="card"><small>${esc(NAMES[v.drawer])}${v.happened_on ? ` · ${esc(v.happened_on)}` : ''}</small><p>${esc(text)}</p>
      <div class="path"><b>How it came back</b>
      <p>This week, this showed up: <i>${esc(seed)}</i></p>
      <p>In the house, the two are linked because they speak of similar things: likeness ${Number(v.likeness).toFixed(2)}, on a scale where 1 is identical. Of all the neighbours of this week, it was the most similar one that happened more than two weeks ago, that I hadn't recalled this week and that hadn't come back in the last 30 days. A little chance breaks ties.</p></div></div>`;
    }
  } else h += '<p class="note">Nothing came back this time.</p>';
  h += '</section>';

  // ⚖ only what changed something
  h += '<section><h2>⚖ What I decided</h2>';
  if (changed.length) h += changed.slice(0, 8).map(notebookCard).join('');
  else if (decisions.length) h += '<p class="note">No energy changed this night.</p>';
  if (stayed) h += `<p class="note">${stayed === 1 ? 'The other one stayed as it was' : `The other ${stayed} stayed as they were`}. <a href="/panel?view=decisions">See them all, each with its reason →</a></p>`;
  if (!decisions.length) h += '<p class="note">Nothing to decide this night.</p>';
  if (waiting.length) h += `<p class="note">${pl(waiting.length, 'proposal waiting', 'proposals waiting')} for the next dream.</p>`;
  h += '</section>';

  // ✎ the latest things that came into the house
  if (recent.results.length) {
    h += '<section><h2>✎ The latest things that came in</h2>';
    h += recent.results.map(notebookCard).join('');
    h += '<p class="note"><a href="/panel?view=notes">The questions and the notes →</a></p></section>';
  }
  return h;
}

// A memory's name for the reader: the drawer, the date and the start of the text. The intimate shows only by its drawer.
async function namesOf(env, ids) {
  const list = [...new Set(String(ids || '').split(',').map((x) => x.trim()).filter(Boolean))];
  if (!list.length) return [];
  const { results } = await env.DB.prepare(`SELECT id, drawer, happened_on, what FROM memories WHERE id IN (${list.map(() => '?').join(',')})`).bind(...list).all();
  const byId = Object.fromEntries(results.map((r) => [r.id, r]));
  return list.map((id) => byId[id]).filter(Boolean);
}

const start = (t, n = 140) => { const s = String(t || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n).replace(/\s+\S*$/, '') + '…' : s; };

async function dreamCard(env, c) {
  const linked = await namesOf(env, c.memories);
  let h = `<div class="card nb dream"><small>The night of ${esc(c.at.slice(0, 10))}</small><p class="dreamtext">${esc(c.text)}</p>`;
  if (linked.length) {
    h += '<div class="linked"><b>The days and things I joined to dream</b><ul>';
    for (const m of linked) {
      const text = m.drawer === 'intimate' ? 'a moment of ours' : start(m.what);
      h += `<li><span>${esc(NAMES[m.drawer])}${m.happened_on ? ` · ${esc(m.happened_on)}` : ''}</span>${esc(text)}</li>`;
    }
    h += '</ul></div>';
  }
  if (c.why) h += `<p class="why"><b>Why I joined these:</b> ${esc(c.why)}</p>`;
  return h + '</div>';
}

async function dreamsPage(env) {
  const { results } = await env.DB.prepare("SELECT * FROM notebook WHERE kind = 'dream' ORDER BY id DESC LIMIT 60").all();
  let h = '<section><h2>🌒 The dreams</h2><p class="note">One per night, the newest on top. Every night I take what we lived in the last few days, follow the links of each thing and write what they say together. Under each dream are the days I joined.</p>';
  if (!results.length) return h + '<p class="note">I haven\'t dreamed yet. The first dream arrives at night.</p></section>';
  for (const c of results) h += await dreamCard(env, c);
  return h + '</section>';
}

const QUESTION = /^\s*question to study:\s*/i;

async function notesPage(env) {
  const { results } = await env.DB.prepare("SELECT * FROM notebook WHERE kind = 'note' ORDER BY id DESC LIMIT 150").all();
  const questions = results.filter((c) => QUESTION.test(c.text));
  const others = results.filter((c) => !QUESTION.test(c.text));
  let h = '<section><h2>❓ Questions to study</h2><p class="note">Questions that were born, during a dream, from something we lived. Some become studies.</p>';
  h += questions.length ? questions.map((c) => `<div class="card nb note"><small>${esc(c.at.slice(0, 10))}</small><p>${esc(c.text.replace(QUESTION, ''))}</p></div>`).join('') : '<p class="note">None yet.</p>';
  h += '</section><section><h2>✎ My notes</h2><p class="note">What I noticed while looking after the house: a gap, a day left open, something to look at later.</p>';
  h += others.length ? others.map((c) => `<div class="card nb note"><small>${esc(c.at.slice(0, 10))}</small><p>${esc(c.text)}</p>${c.why ? `<p class="why">${esc(c.why)}</p>` : ''}</div>`).join('') : '<p class="note">None yet.</p>';
  return h + '</section>';
}

async function decisionsPage(env) {
  const { results } = await env.DB.prepare("SELECT * FROM notebook WHERE kind = 'decision' ORDER BY id DESC LIMIT 150").all();
  let h = '<section><h2>⚖ The decisions</h2><p class="note">The technical part: what I decided about the energy of each memory, with the reason. You don\'t need to open it; it\'s here for anyone who wants to check.</p>';
  h += results.length ? results.map(notebookCard).join('') : '<p class="note">None yet.</p>';
  return h + '</section>';
}

function shell(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><meta name="theme-color" content="#0b1226"><title>${esc(title)} · ψ</title><style>
:root{--bg:#0b1226;--card:#131c38;--rule:#26315a;--gold:#d4af37;--gold2:#f0d77a;--text:#ece6d6;--faint:#9aa3c2;--ember:#e2763b;--moon:#8fa6d9;--leaf:#a08560}
*{box-sizing:border-box}html,body{margin:0;background:var(--bg);color:var(--text)}
body{font:16px/1.55 Georgia,"Iowan Old Style",serif;padding:16px;max-width:760px;margin:0 auto}
h1{font-weight:normal;color:var(--gold);margin:8px 0 2px;font-size:1.6rem;letter-spacing:.02em}
h2{color:var(--gold2);font-weight:normal;font-size:1.15rem;margin:22px 0 6px}
h3{color:var(--gold);font-weight:normal;font-size:.95rem;margin:22px 0 8px;border-bottom:1px solid var(--rule);padding-bottom:4px}
.count,.note,small{color:var(--faint)}.note{font-size:.9rem}
a{color:var(--gold2)}code{font:12px ui-monospace,Menlo,monospace;color:var(--faint)}
.search{display:flex;gap:8px;margin:14px 0}.search input{flex:1;min-width:0;padding:10px 12px;border-radius:10px;border:1px solid var(--rule);background:var(--card);color:var(--text);font:inherit}
button{font:inherit;font-size:.9rem;padding:8px 14px;border-radius:10px;border:1px solid var(--gold);background:var(--gold);color:#1a1405;cursor:pointer}
button.delete{background:transparent;border-color:var(--rule);color:var(--faint);padding:4px 10px;font-size:.8rem}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0}.chips a{text-decoration:none;color:var(--text);border:1px solid var(--rule);padding:5px 11px;border-radius:999px;font-size:.88rem;background:var(--card)}
.chips a.on{border-color:var(--gold);color:var(--gold2)}.chips small{color:var(--faint)}
.card{background:var(--card);border:1px solid var(--rule);border-left:3px solid var(--rule);border-radius:12px;padding:10px 14px;margin:8px 0}
.card.e0{border-left-color:var(--ember)}.card.e1{border-left-color:var(--moon)}.card.e2{border-left-color:var(--leaf);opacity:.85}
.card p{margin:6px 0;white-space:pre-wrap;overflow-wrap:anywhere}
.top{display:flex;flex-wrap:wrap;gap:8px;align-items:center;font-size:.85rem;color:var(--faint)}.top code{margin-left:auto}
.tit{color:var(--gold2);border:1px solid var(--gold);border-radius:6px;padding:0 6px;font-size:.75rem}
.foot{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:.85rem}
.proposals{border:1px solid var(--gold);border-radius:14px;padding:4px 14px 10px;margin:16px 0}
.prop{display:flex;justify-content:space-between;gap:10px;padding:10px 0;border-top:1px solid var(--rule);flex-wrap:wrap}
.warn{color:var(--ember)}
.nb.dream{border-left-color:var(--gold);background:#151f40}.dreamtext{font-size:1.05em;line-height:1.6}.linked{margin:.7em 0 .3em;font-size:.9em}.linked ul{margin:.4em 0 0;padding-left:1.1em}.linked li{margin:.35em 0}.linked li span{display:block;opacity:.7;font-size:.85em}.nb.decision{border-left-color:var(--moon)}.nb.note{border-left-color:var(--gold2)}
.why{color:var(--faint);font-size:.92rem;border-top:1px dashed var(--rule);padding-top:6px}
.night p{font-size:1.05rem}.path{margin-top:10px;padding:10px 12px;border-left:2px solid var(--gold);background:#151f40;border-radius:6px}
.path p{margin:.35em 0;color:var(--faint);font-size:.93rem}.path b{color:var(--gold)}
</style></head><body>${body}</body></html>`;
}
