# Security policy

House of Memory can hold personal and intimate memories. Treat every deployment as a private data system.

## Supported versions

Security fixes are applied to the current `main` branch and the latest published `0.1.x` release.

## Before deployment

- Keep `MCP_KEY` and `PANEL_PASSWORD` only in Cloudflare Secrets. Never place them in source files, `wrangler.jsonc`, screenshots, logs or issue reports.
- Use long, unique values for both secrets. Rotate them immediately if they may have been exposed.
- Protect the Cloudflare account with multi-factor authentication and limit who can access the Worker, D1 database and Vectorize index.
- Review Cloudflare logging and analytics settings. Do not log request bodies, memory contents or connector credentials.
- Decide how backups, retention and deletion should work before storing real memories.
- Review the deployment for your own threat model and privacy requirements. The current release has not received an independent security audit.

The committed `wrangler.jsonc` contains placeholders only. Local Cloudflare state, development secrets and environment files are excluded by `.gitignore`.

## What to report

Please report issues that could allow someone to:

- bypass the MCP key or panel password;
- read, change or delete memories without authorization;
- access another deployment or another person's data;
- expose secrets through logs, errors or responses;
- prevent a requested deletion from removing the memory from every relevant store.

Never include real memories, credentials, private Worker URLs or other personal data in a public issue.

Use GitHub's private vulnerability reporting when it is available. If it is not available, open a minimal issue titled **Security contact request** without technical details or personal data so that a private channel can be arranged.

## If a secret is exposed

Rotate the affected secret in Cloudflare immediately, review recent access and logs, and redeploy if necessary. Remove the secret from the current files and from Git history before making the repository public again.
