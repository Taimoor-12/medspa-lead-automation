#!/usr/bin/env node
/**
 * Pull workflows from n8n → sanitize credential IDs → write to workflows/*.json
 *
 * Usage:  npm run pull           (all workflows in workflow-map.json)
 *         npm run pull -- 03     (only the file whose name starts with "03")
 *
 * Credential IDs are replaced with {{ CREDENTIAL_* }} placeholders.
 * The real IDs are remembered in .n8n-credential-ids.json (gitignored)
 * so `npm run push` can put them back.
 */

const fs = require('fs');
const path = require('path');
const {
  ROOT, getConfig, n8nFetch, readJson,
  placeholderFor, cleanWorkflow, findInlineSecrets,
} = require('./n8n-sync-lib');

const WORKFLOWS_DIR = path.join(ROOT, 'workflows');
const CRED_IDS_FILE = path.join(ROOT, '.n8n-credential-ids.json');

function loadCredIds() {
  try { return JSON.parse(fs.readFileSync(CRED_IDS_FILE, 'utf8')); } catch { return {}; }
}

async function main() {
  const cfg = getConfig();
  const map = readJson('workflow-map.json');
  const filter = process.argv[2];
  const credIds = loadCredIds(); // name → real id

  let failures = 0;
  for (const [file, workflowId] of Object.entries(map)) {
    if (filter && !file.startsWith(filter)) continue;
    try {
      const wf = await n8nFetch(cfg, 'GET', `/workflows/${workflowId}`);
      const clean = cleanWorkflow(wf);

      // Replace credential IDs with placeholders, remember the mapping
      for (const node of clean.nodes || []) {
        for (const cred of Object.values(node.credentials || {})) {
          if (cred && typeof cred === 'object' && cred.name) {
            if (cred.id && !String(cred.id).startsWith('{{')) credIds[cred.name] = cred.id;
            cred.id = `{{ ${placeholderFor(cred.name)} }}`;
          }
        }
      }

      // Refuse to write if a real secret is baked into a node parameter
      const secrets = findInlineSecrets(clean);
      if (secrets.length) {
        console.log(`⚠️  ${file}: real secret(s) found in node parameters — NOT written:`);
        secrets.forEach(s => console.log(`     - ${s}`));
        console.log('     → fix in n8n: move it into a credential (HTTP Header Auth) and re-run pull.\n');
        failures++;
        continue;
      }

      fs.writeFileSync(
        path.join(WORKFLOWS_DIR, file),
        JSON.stringify(clean, null, 2) + '\n',
        'utf8'
      );
      console.log(`✅ ${file}  (from ${workflowId}, ${clean.nodes?.length ?? 0} nodes)`);
    } catch (err) {
      console.log(`❌ ${file}: ${err.message}`);
      failures++;
    }
  }

  fs.writeFileSync(CRED_IDS_FILE, JSON.stringify(credIds, null, 2) + '\n', 'utf8');
  console.log(`\nSaved credential id map → ${path.basename(CRED_IDS_FILE)} (gitignored)`);
  console.log('Next:  git diff   → review → commit → push');
  process.exit(failures ? 1 : 0);
}

main().catch(err => { console.error(err); process.exit(1); });
