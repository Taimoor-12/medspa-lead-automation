#!/usr/bin/env node
/**
 * Push workflows from workflows/*.json → n8n
 *
 * Usage:  npm run push             (all workflows in workflow-map.json)
 *         npm run push -- 03       (only the file whose name starts with "03")
 *         npm run push -- --dry-run  (show what would change, write nothing)
 *
 * Resolves {{ CREDENTIAL_* }} placeholders back to real credential IDs using
 * .n8n-credential-ids.json (written by `npm run pull`).
 * If a credential name has no known ID, that workflow is skipped with a message.
 */

const fs = require('fs');
const path = require('path');
const { ROOT, getConfig, n8nFetch, readJson } = require('./n8n-sync-lib');

const WORKFLOWS_DIR = path.join(ROOT, 'workflows');
const CRED_IDS_FILE = path.join(ROOT, '.n8n-credential-ids.json');

function loadCredIds() {
  if (!fs.existsSync(CRED_IDS_FILE)) {
    console.error('❌ .n8n-credential-ids.json not found — run `npm run pull` once first.');
    process.exit(1);
  }
  return JSON.parse(fs.readFileSync(CRED_IDS_FILE, 'utf8'));
}

async function main() {
  const cfg = getConfig();
  const map = readJson('workflow-map.json');
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const filter = args.find(a => !a.startsWith('--'));
  const credIds = loadCredIds(); // name → real id

  let failures = 0;
  for (const [file, workflowId] of Object.entries(map)) {
    if (filter && !file.startsWith(filter)) continue;
    try {
      const wf = JSON.parse(fs.readFileSync(path.join(WORKFLOWS_DIR, file), 'utf8'));

      // Resolve placeholders → real credential IDs
      const missing = new Set();
      for (const node of wf.nodes || []) {
        for (const cred of Object.values(node.credentials || {})) {
          if (cred && typeof cred === 'object' && typeof cred.id === 'string' && cred.id.startsWith('{{')) {
            const realId = cred.name ? credIds[cred.name] : undefined;
            if (realId) cred.id = realId;
            else missing.add(cred.name || '(unnamed)');
          }
        }
      }

      if (missing.size) {
        console.log(`⏭️  ${file}: no known ID for credential(s): ${[...missing].join(', ')}`);
        console.log('     → create that credential in n8n, then run `npm run pull` once to learn its ID.\n');
        failures++;
        continue;
      }

      const body = {
        name: wf.name,
        nodes: wf.nodes,
        connections: wf.connections,
        settings: wf.settings,
      };

      if (dryRun) {
        console.log(`🔍 ${file} → would PUT ${workflowId} (${body.nodes?.length ?? 0} nodes)`);
      } else {
        await n8nFetch(cfg, 'PUT', `/workflows/${workflowId}`, body);
        console.log(`✅ ${file} → pushed to ${workflowId}`);
      }
    } catch (err) {
      console.log(`❌ ${file}: ${err.message}`);
      failures++;
    }
  }

  if (dryRun) console.log('\nDry run — nothing written.');
  process.exit(failures ? 1 : 0);
}

main().catch(err => { console.error(err); process.exit(1); });
