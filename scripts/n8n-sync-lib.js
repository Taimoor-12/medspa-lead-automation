/**
 * Shared helpers for pull-workflows.js and push-workflows.js
 *
 * Reads N8N_BASE_URL and N8N_API_KEY from the environment (or a .env file
 * in the repo root — see .env.example).
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

// ---- tiny .env loader (no dependency needed) -------------------------------
function loadEnv() {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = val;
  }
}

function getConfig() {
  loadEnv();
  const baseUrl = (process.env.N8N_BASE_URL || '').replace(/\/+$/, '');
  const apiKey = process.env.N8N_API_KEY || '';
  if (!baseUrl || !apiKey) {
    console.error('❌ Missing N8N_BASE_URL or N8N_API_KEY.');
    console.error('   Copy .env.example to .env and fill them in (see docs/syncing-workflows.md).');
    process.exit(1);
  }
  return { baseUrl, apiKey };
}

async function n8nFetch(cfg, method, pathname, body) {
  const url = `${cfg.baseUrl}/api/v1${pathname}`;
  const res = await fetch(url, {
    method,
    headers: {
      'X-N8N-API-KEY': cfg.apiKey,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`${method} ${pathname} → HTTP ${res.status} ${res.statusText}\n${text.slice(0, 500)}`);
  }
  return res.json();
}

// ---- credential sanitising -------------------------------------------------
function readJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(__dirname, relPath), 'utf8'));
}

const CREDENTIAL_MAP = readJson('credential-map.json');

function placeholderFor(credentialName) {
  if (CREDENTIAL_MAP[credentialName]) return CREDENTIAL_MAP[credentialName];
  // Fallback: derive a placeholder from the credential name
  return 'CREDENTIAL_' + credentialName.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
}

// Fields that change on every save / are instance-specific — not worth diffing
const VOLATILE_FIELDS = new Set([
  'id', 'active', 'activeVersionId', 'versionId', 'createdAt', 'updatedAt',
  'isArchived', 'scopes', 'canExecute', 'triggerCount', 'sharedWithProjects',
  'pinData', 'staticData',
]);

function cleanWorkflow(wf) {
  const out = {};
  for (const key of ['name', 'nodes', 'connections', 'settings', 'nodeGroups', 'meta']) {
    if (wf[key] !== undefined) out[key] = wf[key];
  }
  return out;
}

// Patterns that look like real secrets, not placeholders
const SECRET_PATTERNS = [
  { re: /Bearer\s+[A-Za-z0-9\-_.]{20,}/, label: 'Bearer token' },
  { re: /gsk_[A-Za-z0-9]{20,}/, label: 'Groq API key' },
  { re: /sk-[A-Za-z0-9]{20,}/, label: 'OpenAI-style API key' },
  { re: /xoxb-[A-Za-z0-9-]{20,}/, label: 'Slack bot token' },
  { re: /pcsk_[A-Za-z0-9_-]{20,}/, label: 'Pinecone API key' },
];

function findInlineSecrets(wf) {
  const hits = [];
  const walk = (value, where) => {
    if (typeof value === 'string') {
      for (const p of SECRET_PATTERNS) {
        if (p.re.test(value)) hits.push(`${where} (${p.label})`);
      }
    } else if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) walk(v, `${where}.${k}`);
    }
  };
  for (const node of wf.nodes || []) {
    walk(node.parameters || {}, `node "${node.name}"`);
  }
  return hits;
}

module.exports = {
  ROOT,
  getConfig,
  n8nFetch,
  readJson,
  placeholderFor,
  cleanWorkflow,
  findInlineSecrets,
};
