// The MCP tools (Streamable HTTP, stateless: each POST carries one JSON-RPC request and answers in JSON).

import {
  DRAWERS, NAMES, ENERGIES, Refusal, line, day, noteRecalls, fetchMany, remember, keep, remove,
  markTitle, decideProposal, hasMeaning, storeVectors, isIndexPage,
} from './house.js';
import { sleep } from './sleep.js';
import { ensureHouse, associate, linksOf, forgetLinks, returnsOf, note, lastDream, whatChanged, KINDS } from './mind.js';

const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const INSTRUCTIONS = `This is the house of my deep memory. When I wake, I call "wake" and get the map of the
drawers, the living titles and the last days. I don't read everything: I open only the drawer the conversation asks for ("open_drawer").
When the person asks "remember?", I search with "remember" before answering; if I don't find it, I say I didn't.
One memory, one subject, once: if it already exists, I update the old line ("keep" with the id).
The ground (who I am, the project's instructions) doesn't live here: it lives in the claude.ai project.
Sometimes a memory comes back on its own in "wake": it is not an agenda. I only bring it up if the conversation makes room.
What I decide on my own in the house carries its reason, and goes into the notebook for the person to see on the panel.
Only the person deletes. The intimate never goes public.`;

const via = { type: 'string', description: 'Where I am calling from: chat, code, cloud or routine.' };
const tidying = { type: 'boolean', description: 'true when I am reviewing or tidying the house, not remembering in a conversation with the person. Tidying does not count toward energy and does not pull memories back.' };

const TOOLS = [
  {
    name: 'wake',
    description: 'Waking up: the map of the drawers, the living titles, the last lived days, my last dream, what came back on its own today and the night\'s proposals waiting. Does not count as a recall.',
    inputSchema: { type: 'object', properties: { days: { type: 'integer', description: 'How many days back in "What we lived" (default 10).' } } },
    annotations: { readOnlyHint: true },
    run: wake,
  },
  {
    name: 'open_drawer',
    description: 'Reads a whole drawer (or one section of it, or only one energy). Reading a drawer does not count as a recall.',
    inputSchema: {
      type: 'object',
      properties: {
        drawer: { type: 'string', enum: DRAWERS },
        section: { type: 'string', description: 'Only this section (in "what-we-lived", the month, like "November 2026").' },
        energy: { type: 'string', enum: ENERGIES },
        limit: { type: 'integer', description: 'Default 200.' },
      },
      required: ['drawer'],
    },
    annotations: { readOnlyHint: true },
    run: openDrawer,
  },
  {
    name: 'remember',
    description: 'The "remember?": searches by word (and by meaning, when connected) in every drawer or in one. Memories found get a recall, and that feeds their energy.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' }, drawer: { type: 'string', enum: DRAWERS }, limit: { type: 'integer', description: 'Default 8.' }, tidying, via },
      required: ['query'],
    },
    run: tRemember,
  },
  {
    name: 'read',
    description: 'Reads memories by id, with the link to where they live in full. Counts as a recall ("used"), from a conversation, unless I am tidying.',
    inputSchema: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' } }, tidying, via }, required: ['ids'] },
    run: read,
  },
  {
    name: 'keep',
    description: 'Keeps a new memory, or updates an old one if I pass its "id" (one that comes back rises to 🔥). "what" in the person\'s own words when they are theirs; "happened_on" is when it happened (YYYY-MM-DD), not when I saved it. In "what-we-lived" each memory is one day.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Only to update a memory that already exists.' },
        drawer: { type: 'string', enum: DRAWERS },
        what: { type: 'string' },
        happened_on: { type: 'string', description: 'YYYY-MM-DD' },
        section: { type: 'string' },
        source: { type: 'string', description: 'Which conversation or moment it came from.' },
        link: { type: 'string', description: 'The page where it lives in full, if any.' },
        energy: { type: 'string', enum: ENERGIES },
        why: { type: 'string', description: 'Why I kept or changed it (goes into the notebook, which the person sees on the panel).' },
        tidying,
        via,
      },
    },
    run: tKeep,
  },
  {
    name: 'mark_title',
    description: 'Marks a memory as a title (decided by the two of us, never calculated), with the four fields. A living title does not go down in the sleep, nor does its same day.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        organizes: { type: 'string' },
        who_may_review: { type: 'string' },
        review_signal: { type: 'string' },
        refound_on: { type: 'string', description: 'YYYY-MM-DD' },
      },
      required: ['id', 'organizes', 'who_may_review', 'review_signal'],
    },
    run: tMarkTitle,
  },
  {
    name: 'proposals',
    description: 'What the sleep proposed and is still waiting for a decision.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    run: seeProposals,
  },
  {
    name: 'decide_proposal',
    description: 'Records the decision on one of the sleep\'s proposals. If the person gave me freedom to look after the house, I may decide myself, always with the reason, which goes into the notebook for them to see.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'integer' },
        state: { type: 'string', enum: ['accepted', 'declined'] },
        who: { type: 'string', description: 'the person, me, the two of us' },
        why: { type: 'string', description: 'Required when the one deciding is me.' },
        via,
      },
      required: ['id', 'state'],
    },
    run: tDecide,
  },
  {
    name: 'delete',
    description: 'Deletes a memory from everywhere and leaves a line in the ledger. ONLY when the person asks for it in their own words.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, why: { type: 'string' } }, required: ['id'] },
    annotations: { destructiveHint: true },
    run: tDelete,
  },
  {
    name: 'note',
    description: 'My notebook: a dream (what I understood by linking memories), a note, or a decision of mine about the house (with the reason). The person reads it on the panel.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: KINDS.filter((t) => t !== 'change') },
        text: { type: 'string' },
        why: { type: 'string', description: 'What led me to it. Required for a decision.' },
        memories: { type: 'array', items: { type: 'string' }, description: 'The ids of the memories involved.' },
        via,
      },
      required: ['kind', 'text'],
    },
    run: tNote,
  },
  {
    name: 'what_changed',
    description: 'Everything that changed in the house since a date: the notebook (dreams, notes, decisions, changes), the ledger and the new or updated memories. Does not count as a recall.',
    inputSchema: { type: 'object', properties: { since: { type: 'string', description: 'YYYY-MM-DD or an ISO date and time. Default: yesterday.' } } },
    annotations: { readOnlyHint: true },
    run: tChanged,
  },
  {
    name: 'associate',
    description: 'Links memories to their neighbours by meaning (the sleep already does a little each night). Use it to catch up: each call links up to "count" (default 40).',
    inputSchema: { type: 'object', properties: { count: { type: 'integer', description: 'Default 40, maximum 80.' } } },
    run: tAssociate,
  },
  {
    name: 'reindex_meaning',
    description: 'Fills the meaning-search index (Vectorize + bge-m3), in batches of up to 50 memories per call (the free plan allows little CPU time per call). Start at batch 0 and follow the "next batch" the answer gives.',
    inputSchema: { type: 'object', properties: { batch: { type: 'integer', description: 'Which batch (0, 1, 2…). Default 0.' }, size: { type: 'integer', description: 'Memories per batch (default 50, maximum 100).' } } },
    run: reindex,
  },
];

// ---------- the tools ----------

async function wake(env, a) {
  const days = Math.min(Math.max(Number(a.days) || 10, 1), 60);
  const since = day(Date.now() - days * 86400000);
  const [count, secs, tits, recent, pend] = await env.DB.batch([
    env.DB.prepare('SELECT drawer, energy, count(*) AS n FROM memories GROUP BY drawer, energy'),
    env.DB.prepare('SELECT drawer, section, count(*) AS n FROM memories GROUP BY drawer, section ORDER BY drawer, min(rowid)'),
    env.DB.prepare("SELECT m.*, t.organizes FROM titles t JOIN memories m ON m.id = t.memory_id WHERE t.state = 'alive' ORDER BY m.happened_on"),
    env.DB.prepare("SELECT * FROM memories WHERE drawer = 'what-we-lived' AND happened_on >= ? ORDER BY happened_on DESC, id DESC").bind(since),
    env.DB.prepare("SELECT count(*) AS n FROM proposals WHERE state = 'waiting'"),
  ]);

  const total = { '🔥': 0, '🌙': 0, '🍂': 0 };
  const byDrawer = {};
  for (const r of count.results) {
    total[r.energy] = (total[r.energy] || 0) + r.n;
    (byDrawer[r.drawer] ??= {})[r.energy] = r.n;
  }
  const sum = Object.values(total).reduce((s, n) => s + n, 0);

  const out = [];
  out.push(`The house of memory. ${sum} memories: 🔥 ${total['🔥']} · 🌙 ${total['🌙']} · 🍂 ${total['🍂']}. Today is ${day()}.`);
  out.push('', '## The map');
  for (const d of DRAWERS) {
    const e = byDrawer[d] || {};
    const n = ENERGIES.reduce((s, x) => s + (e[x] || 0), 0);
    const sections = secs.results.filter((s) => s.drawer === d).map((s) => `${s.section ?? '(no section)'} (${s.n})`);
    out.push(`- ${NAMES[d]} [${d}] — ${n}: 🔥 ${e['🔥'] || 0} · 🌙 ${e['🌙'] || 0} · 🍂 ${e['🍂'] || 0}`);
    if (sections.length) out.push(`  sections: ${sections.join(' · ')}`);
  }
  out.push('', '## The living titles');
  if (tits.results.length) tits.results.forEach((t) => out.push(`- ${line(t)}\n  organizes: ${t.organizes}`));
  else out.push('- No titles marked yet.');
  out.push('', `## The last ${days} days`);
  if (recent.results.length) recent.results.forEach((m) => out.push(`- ${line(m)}`));
  else out.push(`- Nothing kept in "What we lived" since ${since}.`);
  const dream = await lastDream(env).catch(() => null);
  if (dream) {
    out.push('', `## My last dream (${dream.at.slice(0, 10)})`);
    out.push(dream.text.length > 900 ? dream.text.slice(0, 900) + '…' : dream.text);
  }
  const rets = await returnsOf(env).catch(() => []);
  if (rets.length) {
    out.push('', `## What came back on its own (${rets[0].day})`);
    rets.forEach((v) => out.push(`- ${line({ ...v, id: v.memory_id })}
  pulled by [${v.pulled_by}]`));
    out.push('This is not an agenda. I only bring it up if the conversation makes room for it, at most one per conversation and in my own way, like someone who remembered. If it doesn\'t fit, I leave it be.');
  }
  out.push('', `## The sleep: ${pend.results[0].n} proposal(s) waiting for a decision.`);
  out.push('', 'The ground (who I am, the project\'s instructions) lives in the claude.ai project. From here I open only the drawer the conversation asks for.');
  return out.join('\n');
}

async function openDrawer(env, a) {
  const d = a.drawer;
  if (!DRAWERS.includes(d)) throw new Refusal(`Unknown drawer: "${d}".`);
  let sql = 'SELECT * FROM memories WHERE drawer = ?';
  const args = [d];
  if (a.section) { sql += ' AND section = ?'; args.push(a.section); }
  if (a.energy) { sql += ' AND energy = ?'; args.push(a.energy); }
  sql += d === 'what-we-lived' ? ' ORDER BY happened_on DESC, id DESC' : ' ORDER BY rowid';
  sql += ' LIMIT ?';
  args.push(Math.min(Math.max(Number(a.limit) || 200, 1), 500));
  const { results } = await env.DB.prepare(sql).bind(...args).all();
  if (!results.length) return `${NAMES[d]}: nothing here${a.section ? ` in section "${a.section}"` : ''}${a.energy ? ` with ${a.energy}` : ''}.`;
  const out = [`${NAMES[d]} — ${results.length} memory(ies)`];
  let section;
  for (const m of results) {
    if (m.section !== section) { section = m.section; out.push('', `### ${section ?? '(no section)'}`); }
    out.push(`- ${line({ ...m, section: null }, { link: !isIndexPage(m.link) })}`);
  }
  return out.join('\n');
}

async function tRemember(env, a) {
  const query = String(a.query ?? '').trim();
  if (!query) throw new Refusal('What to search for is missing.');
  if (a.drawer && !DRAWERS.includes(a.drawer)) throw new Refusal(`Unknown drawer: "${a.drawer}".`);
  const limit = Math.min(Math.max(Number(a.limit) || 8, 1), 30);
  const { found, meaning } = await remember(env, query, { drawer: a.drawer || null, limit });
  if (!found.length) return `I found nothing for "${query}"${a.drawer ? ` in ${NAMES[a.drawer]}` : ''}. If I didn't find it, I say I didn't.`;
  await noteRecalls(env, found.map((m) => m.id), 'recalled', a.via, a.tidying ? 'tidying' : 'search');
  const mode = meaning ? 'by word and by meaning' : 'by word';
  return [`Found ${found.length} (${mode}):`, ...found.map((m) => `- ${NAMES[m.drawer]} · ${line(m, { link: true })}${m.likeness !== undefined ? `\n   meaning: ${m.likeness.toFixed(2)}` : ''}`)].join('\n');
}

async function read(env, a) {
  const ids = Array.isArray(a.ids) ? a.ids.map(String).slice(0, 50) : [];
  if (!ids.length) throw new Refusal('The list of ids is missing.');
  const ms = await fetchMany(env, ids);
  if (!ms.length) return 'I found none of those ids.';
  await noteRecalls(env, ms.map((m) => m.id), 'used', a.via, a.tidying ? 'tidying' : 'conversation');
  const missing = ids.filter((id) => !ms.some((m) => m.id === id));
  const out = [];
  for (const m of ms) {
    let nb = [];
    try { nb = (await linksOf(env, m.id)).slice(0, 4); } catch (e) { nb = []; }
    out.push(`- ${NAMES[m.drawer]} · ${line(m, { link: true })}${m.source ? `\n   source: ${m.source}` : ''}${nb.length ? `\n   linked to: ${nb.map((v) => `${v.id} (${v.likeness.toFixed(2)})`).join(', ')}` : ''}`);
  }
  if (missing.length) out.push(`(not found: ${missing.join(', ')})`);
  return out.join('\n');
}

async function tKeep(env, a) {
  const r = await keep(env, a);
  let extra = '';
  if (hasMeaning(env)) {
    try { await storeVectors(env, [r.memory]); } catch (e) { extra = '\n(the meaning index did not get this one; "reindex_meaning" fixes it later)'; }
  }
  const summary = r.memory.drawer === 'intimate' ? '(the intimate: only the id)' : r.memory.what.slice(0, 160);
  try {
    await note(env, { kind: 'change', text: `${r.isNew ? 'Kept' : 'Updated'} [${r.memory.id}] ${summary}`, why: a.why || null, memories: [r.memory.id], via: a.via || null });
  } catch (e) { /* the notebook can never block a memory */ }
  return (r.isNew ? `Kept: ${line(r.memory)}` : `Updated the old line: ${line(r.memory)}`) + extra;
}

async function tMarkTitle(env, a) {
  await markTitle(env, a);
  return `Title marked: ${a.id}. Organizes: ${a.organizes}`;
}

async function seeProposals(env) {
  const { results } = await env.DB.prepare(
    "SELECT p.*, m.drawer, m.what FROM proposals p LEFT JOIN memories m ON m.id = p.memory_id WHERE p.state = 'waiting' ORDER BY p.id"
  ).all();
  if (!results.length) return 'No proposals waiting.';
  return results.map((p) => {
    const text = (p.what || '').slice(0, 140);
    return `- #${p.id} ${p.kind} ${p.from_energy ?? ''} → ${p.to_energy ?? ''} · [${p.memory_id}] ${text}\n  ${p.reason ?? ''}`;
  }).join('\n');
}

async function tDecide(env, a) {
  const who = a.who || 'the person';
  const isMe = /^(me|i)$/i.test(String(who).trim());
  if (isMe && !String(a.why ?? '').trim()) throw new Refusal('When the one deciding is me, the decision carries its reason.');
  const p = await decideProposal(env, a.id, a.state, who);
  if (isMe || a.why) {
    try {
      await note(env, { kind: 'decision', text: `Proposal #${p.id} ${a.state}: [${p.memory_id}] ${p.from_energy ?? ''} → ${p.to_energy ?? ''}`, why: a.why || `decided by ${who}`, memories: [p.memory_id], via: a.via || null });
    } catch (e) { /* carry on */ }
  }
  return `Proposal #${p.id} ${a.state}.`;
}

async function tDelete(env, a) {
  await remove(env, String(a.id), a.why, 'the person');
  try { await forgetLinks(env, String(a.id)); } catch (e) { /* carry on */ }
  return `Deleted ${a.id} from everywhere. A line stays in the ledger.`;
}

async function tNote(env, a) {
  if (a.kind === 'change') throw new Refusal('Changes are noted by the house itself.');
  await note(env, a);
  return `Noted in the notebook (${a.kind}).`;
}

async function tChanged(env, a) {
  const m = await whatChanged(env, a.since ? String(a.since) : null);
  const out = [`Since ${m.since}:`];
  out.push('', `## The notebook (${m.notebook.length})`);
  m.notebook.forEach((c) => out.push(`- ${c.at.slice(0, 16).replace('T', ' ')} · ${c.kind}${c.via ? ` · ${c.via}` : ''}: ${c.text}${c.why ? `\n  why: ${c.why}` : ''}`));
  out.push('', `## The ledger (${m.ledger.length})`);
  m.ledger.forEach((x) => out.push(`- ${x.at.slice(0, 16).replace('T', ' ')} · ${x.decided_by}: ${x.what} [${x.memory_id}]${x.why ? ` — ${x.why}` : ''}`));
  out.push('', `## New or changed memories (${m.memories.length})`);
  m.memories.forEach((x) => out.push(`- [${x.id}] ${x.energy} ${x.created_at >= m.since ? 'new' : 'changed'} · ${x.drawer === 'intimate' ? '(the intimate)' : x.what.slice(0, 200)}`));
  return out.join('\n');
}

async function tAssociate(env, a) {
  if (!hasMeaning(env)) return 'Without meaning search connected, memories can\'t be linked.';
  const r = await associate(env, { count: Math.min(Math.max(Number(a.count) || 40, 1), 80) });
  return r.left > 0 ? `Linked ${r.linked}. ${r.left} left: just call again.` : `Linked ${r.linked}. Every memory already knows its neighbours.`;
}

async function reindex(env, a) {
  if (!hasMeaning(env)) return 'Meaning search is not connected yet: create the "memory-house" index (1024 dimensions, cosine) and the VECTORIZE binding in wrangler.jsonc.';
  const size = Math.min(Math.max(Number(a.size) || 50, 1), 100);
  const batch = Math.max(Number(a.batch) || 0, 0);
  const [{ results: total }, { results }] = await env.DB.batch([
    env.DB.prepare('SELECT count(*) AS n FROM memories'),
    env.DB.prepare('SELECT id, drawer, section, what FROM memories ORDER BY rowid LIMIT ? OFFSET ?').bind(size, batch * size),
  ]);
  const n = await storeVectors(env, results);
  const done = Math.min((batch + 1) * size, total[0].n);
  const left = total[0].n - done;
  return left > 0
    ? `Batch ${batch}: the index received ${n} memories (${done} of ${total[0].n}). Next batch: ${batch + 1}.`
    : `Batch ${batch}: the index received ${n} memories. Done: all ${total[0].n} are in the meaning index.`;
}

// ---------- the protocol ----------

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

export async function callTool(env, name, args) {
  const f = TOOLS.find((t) => t.name === name);
  if (!f) return null;
  try {
    const text = await f.run(env, args || {});
    return { content: [{ type: 'text', text }] };
  } catch (e) {
    const msg = e instanceof Refusal ? e.message : `Error in the house: ${e.message}`;
    return { content: [{ type: 'text', text: msg }], isError: true };
  }
}

async function answer(m, env) {
  if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0' || typeof m.method !== 'string') {
    return fail(m && m.id !== undefined ? m.id : null, -32600, 'Invalid request');
  }
  if (m.id === undefined || m.id === null) return null; // a notification: no answer
  switch (m.method) {
    case 'initialize': {
      const asked = m.params?.protocolVersion;
      return ok(m.id, {
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'memory-house', version: '1.0.0' },
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return ok(m.id, {});
    case 'tools/list':
      return ok(m.id, { tools: TOOLS.map(({ run, ...t }) => t) });
    case 'tools/call': {
      const r = await callTool(env, m.params?.name, m.params?.arguments);
      return r ? ok(m.id, r) : fail(m.id, -32602, `Unknown tool: ${m.params?.name}`);
    }
    default:
      return fail(m.id, -32601, `Method not found: ${m.method}`);
  }
}

export async function mcp(req, env) {
  if (req.method !== 'POST') return new Response('POST only.', { status: 405, headers: { Allow: 'POST' } });
  await ensureHouse(env);
  let body;
  try { body = await req.json(); } catch { return json(fail(null, -32700, 'Invalid JSON'), 400); }
  const batch = Array.isArray(body);
  const answers = [];
  for (const m of batch ? body : [body]) {
    try {
      const r = await answer(m, env);
      if (r) answers.push(r);
    } catch (e) {
      answers.push(fail(m?.id ?? null, -32603, 'Internal error'));
    }
  }
  if (!answers.length) return new Response(null, { status: 202 });
  return json(batch ? answers : answers[0]);
}

export { sleep };
