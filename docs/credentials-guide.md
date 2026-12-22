# Credentials Setup Guide

Complete setup instructions for all 11 credential types used in the MedSpa Lead Automation workflows.

---

## Credential Inventory

| # | Credential Name (in Workflows) | Type | Workflows | Purpose |
|---|-------------------------------|------|-----------|---------|
| 1 | `MedSpa Lead DB` | PostgreSQL | 01, 02, 04 | Leads table (ingestion, classification lookup, escalation) |
| 2 | `Postgres account` | PostgreSQL | 03, 05, 06 | Lead updates (RAG response, reply handler, follow-up) |
| 3 | `OpenRouter account` | OpenRouter API | 02, 03, 04 | Jev classification, Nemotron generation |
| 4 | `OpenRouter (OpenAi)` | OpenAI API (via OpenRouter) | 03, 07 | Embeddings (text-embedding-3-small) |
| 5 | `Pinecone account` | Pinecone API | 03, 07 | Vector store (RAG queries, knowledge upsert) |
| 6 | `Pinecone API Key` | HTTP Header Auth | 07 | Direct vector deletion (Pinecone REST API) |
| 7 | `Gmail account` | Gmail OAuth2 | 03, 04, 05, 06 | Email send/reply, thread fetch, trigger polling |
| 8 | `Slack account MedSpa` | Slack OAuth2 | 04 | #customer-support notifications |
| 9 | `Google Drive account` | Google Drive OAuth2 | 07 | Folder watch, file listing, download |
| 10 | `Google Sheets account` | Google Sheets OAuth2 | 07 | Record manager (hash tracking) |
| 11 | `Groq API` | HTTP Header Auth | 01 | Prompt Guard (Llama Prompt Guard 2) |

> **Note**: Workflows use two separate PostgreSQL credentials (`MedSpa Lead DB` and `Postgres account`) pointing to the same database. This mirrors the original setup. You can consolidate to one credential if preferred.

---

## 1. PostgreSQL Credentials (`MedSpa Lead DB`, `Postgres account`)

### n8n Credential Type: **PostgreSQL**

### Required Fields
| Field | Value |
|-------|-------|
| Host | Your PostgreSQL host (e.g., `localhost`, `db.example.com`, Cloud SQL IP) |
| Port | `5432` (default) |
| Database | `medspa_leads` (or your database name) |
| User | Database user with read/write on `leads` table |
| Password | User password |
| SSL | `Require` (recommended for production) |
| Certificate | (Optional) CA cert for managed DBs |

### Database Setup
```sql
-- Run once to create leads table
CREATE TABLE leads (
    lead_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT NOT NULL,
    phone TEXT,
    name TEXT,
    initial_inquiry TEXT,
    conversation_history JSONB DEFAULT '[]',
    followup_stage INT DEFAULT 0,
    followup_eligible BOOLEAN DEFAULT false,
    next_followup_at TIMESTAMPTZ,
    escalated BOOLEAN DEFAULT false,
    status TEXT DEFAULT 'active',
    gmail_thread_id TEXT,
    gmail_message_id TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Indexes for follow-up query performance
CREATE INDEX idx_leads_followup ON leads (followup_eligible, escalated, followup_stage, next_followup_at);
CREATE INDEX idx_leads_email_thread ON leads (email, gmail_thread_id);
```

### n8n Setup
1. **Credentials → New Credential → PostgreSQL**
2. Name: `MedSpa Lead DB` (for workflows 01, 02, 04)
3. Fill fields above → **Save**
4. **Duplicate** credential → Name: `Postgres account` (for workflows 03, 05, 06)

---

## 2. OpenRouter API (`OpenRouter account`)

### n8n Credential Type: **OpenRouter API**

### Required Fields
| Field | Value |
|-------|-------|
| API Key | Your OpenRouter API key (from [openrouter.ai/keys](https://openrouter.ai/keys)) |

### Models Used
| Workflow | Model | Purpose |
|----------|-------|---------|
| 02 | `typesafe/jev-1.14` | Structured classification (noul, choice) |
| 03 | `nvidia/nemotron-3.5-lightning:free` | RAG response generation |
| 04 | (via workflow 02) | Same as 02 |

### n8n Setup
1. **Credentials → New Credential → OpenRouter API**
2. Name: `OpenRouter account`
3. Paste API Key → **Save**

### Cost Notes
- Jev: ~$0.50/1M tokens (classification only)
- Nemotron 3.5 Ultra: Free tier available on OpenRouter
- Monitor usage at [openrouter.ai/activity](https://openrouter.ai/activity)

---

## 3. OpenAI Embeddings via OpenRouter (`OpenRouter (OpenAi)`)

### n8n Credential Type: **OpenAI API**

### Required Fields
| Field | Value |
|-------|-------|
| Base URL | `https://openrouter.ai/api/v1` |
| API Key | Your OpenRouter API key (same as above) |

### Models Used
| Workflow | Model | Dimensions |
|----------|-------|------------|
| 03 | `text-embedding-3-small` | 512 (via `options.dimensions`) |
| 07 | `text-embedding-3-small` | 512 (via `options.dimensions`) |

### n8n Setup
1. **Credentials → New Credential → OpenAI API**
2. Name: `OpenRouter (OpenAi)`
3. Base URL: `https://openrouter.ai/api/v1`
4. API Key: Your OpenRouter key → **Save**

> **Why OpenAI credential for OpenRouter?** The `@n8n/n8n-nodes-langchain.embeddingsOpenAi` node expects OpenAI-compatible API. OpenRouter provides this at `/api/v1`.

---

## 4. Pinecone Vector Store (`Pinecone account`)

### n8n Credential Type: **Pinecone API**

### Required Fields
| Field | Value |
|-------|-------|
| API Key | Your Pinecone API key (from [pinecone.io console](https://app.pinecone.io)) |
| Environment | (Auto-detected from API key for serverless) |

### Index Configuration
| Setting | Value |
|---------|-------|
| Index Name | `ai-agents-course` (or your index) |
| Namespace | `glow-aesthetics` |
| Dimension | 512 |
| Metric | `cosine` |
| Pod Type | Serverless (recommended) |

### n8n Setup
1. **Credentials → New Credential → Pinecone API**
2. Name: `Pinecone account`
3. Paste API Key → **Save**

### Verify Index
```bash
# Via Pinecone CLI or console
pinecone describe-index ai-agents-course
# Should show: dimension=512, metric=cosine, serverless
```

---

## 5. Pinecone Direct API (`Pinecone API Key`)

### n8n Credential Type: **HTTP Header Auth**

### Required Fields
| Field | Value |
|-------|-------|
| Name | `X-Pinecone-Api-Version` |
| Value | `2025-04` |
| Name | `Content-Type` |
| Value | `application/json` |
| Name | `Api-Key` |
| Value | Your Pinecone API key |

### Used In
- **Workflow 07**: `Delete existing document vectors` node
- **Endpoint**: `POST https://<index-host>/vectors/delete`
- **Purpose**: Delete vectors by metadata filter (`file_id`) before re-upserting updated documents

### n8n Setup
1. **Credentials → New Credential → HTTP Header Auth**
2. Name: `Pinecone API Key`
3. Add headers above → **Save**

### Get Index Host
```bash
# From Pinecone console or API
# Format: https://<index-name>-<project-id>.svc.<region>.pinecone.io
# Example: https://ai-agents-course-hzcywld.svc.aped-4627-b74a.pinecone.io
```
Update the URL in workflow 07 node `Delete existing document vectors` to match your index host.

---

## 6. Gmail OAuth2 (`Gmail account`)

### n8n Credential Type: **Gmail OAuth2 API**

### Required OAuth Scopes
```
https://www.googleapis.com/auth/gmail.send
https://www.googleapis.com/auth/gmail.readonly
https://www.googleapis.com/auth/gmail.modify
```

### Google Cloud Setup
1. Go to [Google Cloud Console](https://console.cloud.google.com)
2. **APIs & Services → Credentials → Create Credentials → OAuth Client ID**
3. Application type: **Web application**
4. Authorized redirect URIs:
   - Self-hosted n8n: `https://your-n8n.domain/rest/oauth2-credential/callback`
   - n8n Cloud: `https://<your-space>.n8n.cloud/rest/oauth2-credential/callback`
5. **OAuth Consent Screen**: Add scopes above, set to **External** (or Internal for Workspace)
6. **Test Users**: Add your email during development

### n8n Setup
1. **Credentials → New Credential → Gmail OAuth2 API**
2. Name: `Gmail account`
3. Client ID & Secret from Google Cloud
3. **Connect** → Authorize with Google → **Save**

### Used In
| Workflow | Purpose |
|----------|---------|
| 03 | Send new email + thread reply |
| 04 | Send escalation acknowledgment email |
| 05 | **Trigger**: Poll unread inbox (`q: "in:inbox -from:me"`) |
| 06 | Fetch thread + reply in thread (follow-ups) |

### Rate Limits
- 250 quota units/user/second
- Workflow 06 uses `SplitInBatches(1) + Wait(3s)` → ~20 req/min (safe)

---

## 7. Slack OAuth2 (`Slack account MedSpa`)

### n8n Credential Type: **Slack OAuth2 API**

### Required Scopes
```
chat:write
channels:read
groups:read
```

### Slack App Setup
1. Go to [Slack API Apps](https://api.slack.com/apps) → **Create New App → From Scratch**
2. Name: `MedSpa Notifications` → Select Workspace
3. **OAuth & Permissions → Scopes → Add**:
   - `chat:write`, `channels:read`, `groups:read`
4. **Install to Workspace** → Allow
5. **Bot User OAuth Token** (starts with `xoxb-`) → Copy

### Channel Setup
1. Create `#customer-support` channel (or use existing)
2. Invite the bot: `/invite @MedSpa Notifications`
3. Get Channel ID: Right-click channel → **Copy Link** → Extract ID (`C0BM1MLF7U5` format)
4. Update workflow 04 node `Notify #customer-support` → `channelId` with your Channel ID

### n8n Setup
1. **Credentials → New Credential → Slack OAuth2 API**
2. Name: `Slack account MedSpa`
3. Client ID & Secret from Slack App → **Connect** → **Save**

---

## 8. Google Drive OAuth2 (`Google Drive account`)

### n8n Credential Type: **Google Drive OAuth2 API**

### Required Scopes
```
https://www.googleapis.com/auth/drive.readonly
https://www.googleapis.com/auth/drive.file
```

### Google Cloud Setup
1. Same project as Gmail (or new) → **APIs & Services → Enable Google Drive API**
2. **Credentials → OAuth Client ID** (reuse or create new)
3. Add Drive scopes to **OAuth Consent Screen**
4. Same redirect URI as Gmail

### Folder Setup
1. Create folder in Google Drive: `Glow Aesthetics Knowledge Base`
2. Get Folder ID: Open folder → URL `https://drive.google.com/drive/folders/13BZooCgAuI_4d_bR27iW53c1vO7AZrwe`
3. Update workflow 07:
   - `Search files and folders` → `folderId`
   - `create` trigger → `folderToWatch`
   - `update` trigger → `folderToWatch`

### n8n Setup
1. **Credentials → New Credential → Google Drive OAuth2 API**
2. Name: `Google Drive account`
3. Client ID & Secret → **Connect** → **Save**

---

## 9. Google Sheets OAuth2 (`Google Sheets account`)

### n8n Credential Type: **Google Sheets OAuth2 API**

### Required Scopes
```
https://www.googleapis.com/auth/spreadsheets
```

### Spreadsheet Setup
1. Create Google Sheet: `Record Manager - Glow Aesthetics`
2. **Sheet1** (default) with headers:
   | A | B | C |
   |---|---|---|
   | id | file_name | hash_id |
3. Get Spreadsheet ID: URL `https://docs.google.com/spreadsheets/d/14WvT_zYMrnGJLVPCZBreyioxeu-nBTjAZwpG2h2zq0U/edit`
4. Update workflow 07:
   - `searchRecordManger` → `documentId`
   - `Add to Record Manger` → `documentId`

### n8n Setup
1. **Credentials → New Credential → Google Sheets OAuth2 API**
2. Name: `Google Sheets account`
3. Client ID & Secret (same as Drive/Gmail) → **Connect** → **Save**

---

## 10. Groq API (`Groq API`)

### n8n Credential Type: **HTTP Header Auth**

### Required Fields
| Field | Value |
|-------|-------|
| Name | `Authorization` |
| Value | `Bearer YOUR_GROQ_API_KEY` |

### Get API Key
1. Go to [Groq Console](https://console.groq.com/keys)
2. **Create API Key** → Copy

### Model Used
- `meta-llama/llama-prompt-guard-2-86m` (free tier)

### n8n Setup
1. **Credentials → New Credential → HTTP Header Auth**
2. Name: `Groq API`
3. Add header above → **Save**

### Used In
- **Workflow 01**: `Prompt Guard` node — prompt injection detection

---

## Environment Variable Mapping (for CI/CD)

```bash
# .env.example
# Database
POSTGRES_HOST=localhost
POSTGRES_PORT=5432
POSTGRES_DB=medspa_leads
POSTGRES_USER=n8n_user
POSTGRES_PASSWORD=secure_password

# OpenRouter
OPENROUTER_API_KEY=sk-or-...

# Pinecone
PINECONE_API_KEY=pcsk-...
PINECONE_INDEX=ai-agents-course
PINECONE_NAMESPACE=glow-aesthetics
PINECONE_HOST=https://ai-agents-course-xxx.svc.xxx.pinecone.io

# Google (OAuth - use n8n credential UI instead)
# GOOGLE_CLIENT_ID=...
# GOOGLE_CLIENT_SECRET=...

# Slack
SLACK_BOT_TOKEN=xoxb-...
SLACK_CHANNEL_ID=C0BM1MLF7U5

# Groq
GROQ_API_KEY=gsk_...

# Google Drive/Sheets (OAuth - use n8n credential UI)
# GOOGLE_DRIVE_FOLDER_ID=13BZooCgAuI_4d_bR27iW53c1vO7AZrwe
# GOOGLE_SHEETS_ID=14WvT_zYMrnGJLVPCZBreyioxeu-nBTjAZwpG2h2zq0U
```

> **Security**: Never commit `.env` files. Use n8n's credential UI for OAuth secrets. For self-hosted n8n, use Docker secrets or Kubernetes secrets to inject env vars at runtime.

---

## Quick Verification Checklist

After creating all credentials, verify each workflow can connect:

- [ ] **01**: Webhook accessible + Groq API responds + Postgres inserts
- [ ] **02**: OpenRouter Jev returns structured output + Postgres fetches lead
- [ ] **03**: Pinecone query returns results + Nemotron generates + Gmail sends
- [ ] **04**: Slack posts to #customer-support + Gmail sends + Postgres updates
- [ ] **05**: Gmail trigger polls + Postgres finds lead + workflow 02 invoked
- [ ] **06**: Cron runs hourly + Postgres query returns leads + Gmail replies
- [ ] **07**: Drive triggers fire + Sheets record manager updates + Pinecone upserts

---

*For workflow-specific input/output schemas and testing steps, see [workflow-overview.md](workflow-overview.md).*