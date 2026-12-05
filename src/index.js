// memory-house: the front door.
//   POST /mcp   → the MCP tools (the key is the MCP_KEY secret you set on Cloudflare)
//   /panel      → the panel (password: the PANEL_PASSWORD secret)
//   the clock   → the night's sleep, which only proposes

import { mcp } from './mcp.js';
import { panel } from './panel.js';
import { sleep } from './sleep.js';
import { same } from './key.js';

const VERSION = '1.0';
const text = (s, status = 200) => new Response(s, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Robots-Tag': 'noindex', 'X-House': VERSION } });

// The key preferably arrives in a header (the connector keeps it locked and never shows it again):
//   Authorization: Bearer <key>   or   X-Key: <key>
// The older way, with the key at the end of the address (/mcp/<key>), still works.
function keyOfRequest(req, p) {
  const auth = req.headers.get('Authorization') || '';
  if (/^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim();
  const x = req.headers.get('X-Key');
  if (x) return x.trim();
  try { return decodeURIComponent(p.slice(5).replace(/\/+$/, '')); } catch { return ''; }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname;

    if (p === '/') return Response.redirect(`${url.origin}/panel`, 302);
    if (p === '/robots.txt') return text('User-agent: *\nDisallow: /\n');

    if (p === '/mcp' || p.startsWith('/mcp/')) {
      if (!env.MCP_KEY) return text('The door has no key yet: the MCP_KEY secret is missing.', 503);
      const key = keyOfRequest(req, p);
      if (!key || !(await same(key, env.MCP_KEY))) return text('Not found.', 404);
      return mcp(req, env);
    }

    if (p === '/panel' || p.startsWith('/panel/')) return panel(req, env);

    return text('Not found.', 404);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(sleep(env));
  },
};
