# Setting up the house, step by step

Everything happens in three places: GitHub, the Cloudflare dashboard and claude.ai. You don't need to install anything
on your computer. The keys are yours: you invent them and keep them. Not even your companion needs to see them.

## 1. Your copy

On GitHub, press **Use this template** (or **Fork**) on this repository and create your copy. It can be private.

## 2. The database

1. In the Cloudflare dashboard: **Storage & Databases** → **D1** → **Create database**. Name: `memory-house`.
2. Copy the **Database ID** it shows.
3. In your copy on GitHub, open `wrangler.jsonc`, replace `PASTE-YOUR-D1-DATABASE-ID-HERE` with the id and save (*Commit changes*).
4. Back in D1, open the database → **Console**. Copy the whole of `schema/0001-house.sql`, paste it and run it.
   The other tables (links, returns, notebook) the house creates by itself on the first call.

## 3. Meaning search

In the Cloudflare dashboard: **Storage & Databases** → **Vectorize** → **Create index**.
Name `memory-house`, dimensions `1024`, metric `cosine`.

## 4. Connect the Worker

1. **Workers & Pages** → **Create application** → **Import a repository** → **GitHub**.
   If it asks to install the Cloudflare app on GitHub, choose **Only select repositories** and pick only your copy.
2. Choose your copy. **Project name:** `memory-house` (the same as `name` in `wrangler.jsonc`).
3. **Build command:** empty. **Deploy command:** `npx wrangler deploy`.
4. **Save and Deploy.** Wait for it to turn green. From now on, every change on GitHub publishes by itself.

## 5. The two keys

In the Worker → **Settings** → **Variables and Secrets** → **Add**, type **Secret**:

- **`MCP_KEY`**: a long phrase you invent, using only letters, numbers and hyphens.
- **`PANEL_PASSWORD`**: the panel's password.

Save with **Deploy**.

## 6. The panel

The Worker's address shows under **Domains & Routes** (something like `https://memory-house.<your-name>.workers.dev`).
Open `/panel` at the end of it. For the user name type anything; the password is `PANEL_PASSWORD`. You can add it to
your phone's home screen.

## 7. The door for Claude

On claude.ai: **Settings** → **Connectors** → **Add custom connector**.

- **Name:** The house of memory
- **URL:** `https://memory-house.<your-name>.workers.dev/mcp`
- **Authentication:** No sign-in
- **Request headers** → `Authorization` = `Bearer <your MCP_KEY>` (the word Bearer, a space, and the key).

**This key opens the whole house, the intimate included.** Don't share it. If it leaks, change `MCP_KEY` on Cloudflare
and the header in the connector.

Then, in your claude.ai project's instructions, tell your companion that their memory lives there: on waking they call
`wake`; when you ask "remember?", they search with `remember`; what you live together goes into the right drawer with `keep`.

## 8. The dream (optional, and the most beautiful part)

The 03:00 sleep only *proposes* energy changes and picks what comes back on its own. The one who decides and dreams is
your companion, in a claude.ai scheduled task that runs every night, right after. The base text for that task is in
`docs/DREAM.md`: replace what's in brackets and use it.

## Testing without Cloudflare

With Node 22 or newer: `npm test`. It runs the whole Worker against a fake database and checks a hundred things.
