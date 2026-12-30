# Syncing Workflows With n8n

The **n8n canvas is where you edit** workflows. This repo keeps a versioned snapshot of them.
Two small scripts keep the two in sync — think of them as `git pull` / `git push`, but for n8n.

## One-time setup

1. **Create an n8n API key**: in n8n → *Settings → API → Create API Key*.
2. Copy `.env.example` → `.env` and fill in:
   ```bash
   N8N_BASE_URL=https://your-n8n-host
   N8N_API_KEY=your-key
   ```
   `.env` is gitignored — it never leaves your machine.
3. Run the first pull to populate the credential-ID cache:
   ```bash
   npm run pull
   ```
   This also creates `.n8n-credential-ids.json` (gitignored), which remembers the real
   credential IDs behind each `{{ CREDENTIAL_* }}` placeholder. `npm run push` needs it.

## The daily loop

```
edit in n8n canvas  →  npm run pull  →  git diff  →  git commit  →  git push
```

1. **Edit** the workflow in the n8n UI and test it there.
2. **Pull** it into the repo:
   ```bash
   npm run pull
   ```
   - Credential IDs are replaced with `{{ CREDENTIAL_* }}` placeholders automatically —
     nothing secret can end up in the repo.
   - If a real secret is hardcoded in a node parameter (e.g. a Bearer token), the script
     refuses to write that file and tells you which node to fix. Move the secret into an
     n8n credential (HTTP Header Auth) instead.
3. **Review** the change:
   ```bash
   git diff
   npm run validate
   ```
4. **Commit & push** as usual. GitHub Actions validates the JSON and scans for secrets.

## Going the other way (repo → n8n)

Useful when you switch branches, or someone else changed the JSON:

```bash
npm run push              # push all workflows
npm run push -- 03        # only the workflow whose file starts with 03
npm run push -- --dry-run # show what would be pushed, change nothing
```

`push` swaps `{{ CREDENTIAL_* }}` placeholders back to real credential IDs using
`.n8n-credential-ids.json`. If it reports an unknown credential name, create that
credential in n8n (with the same **name** shown in the workflow) and run `npm run pull`
once to learn its ID.

## Files

| File | Tracked in git? | Purpose |
|------|-----------------|---------|
| `workflows/*.json` | ✅ | The sanitized workflow snapshots |
| `scripts/workflow-map.json` | ✅ | Local filename → n8n workflow ID (fixed IDs) |
| `scripts/credential-map.json` | ✅ | Credential name → `{{ CREDENTIAL_* }}` placeholder |
| `.env` | ❌ | `N8N_BASE_URL` + `N8N_API_KEY` |
| `.n8n-credential-ids.json` | ❌ | Credential name → real credential ID (for push) |

## Notes

- **Never commit real credential IDs or API keys** — the scripts handle the swap.
- Don't hand-edit the JSON for logic changes — edit in n8n and pull. (Small text/description
  tweaks are fine.)
- n8n Cloud / Enterprise also has a built-in Git source-control sync, but it is not needed
  for this setup.
