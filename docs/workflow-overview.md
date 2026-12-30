# Workflow Reference Guide

One-page reference for each of the 7 workflows in the MedSpa Lead Automation system.

---

## 01. Lead Ingestion (`01-lead-ingestion.json`)

### Purpose
Entry point for new leads. Receives webhook payload, validates against prompt injection, normalizes data, stores in Postgres, triggers classification.

### Trigger
- **Webhook**: `POST /webhook/lead`
- **Response Mode**: Respond using "Respond to Webhook" node (not configured in this workflow)

### Nodes

| Node | Type | Purpose |
|------|------|---------|
| Webhook | `n8n-nodes-base.webhook` | HTTP entry point |
| Prompt Guard | `n8n-nodes-base.httpRequest` → Groq | Llama Prompt Guard 2 injection detection |
| Filter out prompt injection attempt | `n8n-nodes-base.filter` | Block if guard score ≥ 0.5 |
| Normalize Payload | `n8n-nodes-base.set` | Extract email, name, phone, message; create initial conversation_history |
| Execute a SQL query | `n8n-nodes-base.postgres` | INSERT into `leads`, RETURNING `lead_id` |
| Call 'Classify MedSpa Lead Inquiry' | `n8n-nodes-base.executeWorkflow` | Invoke workflow 02 with lead_id + inquiry + history |

### Input (Webhook Body)
```json
{
  "name": "string",
  "email": "string",
  "phone": "string",
  "message": "string"
}
```

### Output
- **Success**: Lead created in DB, classification workflow invoked
- **Blocked**: Prompt injection detected → filtered out (no DB insert)

### Credentials
- `Groq API` (HTTP Header Auth) — Prompt Guard
- `MedSpa Lead DB` (PostgreSQL) — Leads table

### Testing
```bash
curl -X POST https://your-n8n/webhook/lead \
  -H "Content-Type: application/json" \
  -d '{"name":"Test","email":"test@example.com","phone":"+15551234567","message":"Hi, what are your hours?"}'
```
Verify: Lead row in `leads` table with `status='active'`, `followup_stage=0`.

---

## 02. Classify Lead Inquiry (`02-classify-lead-inquiry.json`)

### Purpose
**Brain of the system**. Uses Jev (typesafe/jev-1.14) via OpenRouter to classify inquiry with structured output. Routes to RAG response or human escalation. Determines follow-up eligibility.

### Trigger
- **Execute Workflow Trigger** — Called by workflows 01 and 05

### Input
```typescript
{
  lead_id: string;
  inquiry: string;
  conversation_history: Array<{role, content, timestamp}>;
  gmail_message_id?: string;   // From reply handler
  gmail_thread_id?: string;    // From reply handler
}
```

### Nodes

| Node | Type | Purpose |
|------|------|---------|
| When Executed by Another Workflow | `executeWorkflowTrigger` | Receives input |
| Jev Classification (OpenRouter) | `httpRequest` → OpenRouter `/alpha/decisions` | Structured classification via Jev |
| Merge | `merge` (combineAll) | Combine Jev output with original input |
| Format Output | `set` | Parse Jev `noul`/`choice` → boolean `needs_human`, `confidence`, `reason` |
| Get lead data | `postgres` | Fetch full lead row by `lead_id` |
| Can AI Handle? | `if` (boolean) | Branch: `needs_human=false` → RAG; `true` → Escalate |
| Should we followup? | `set` | Parse Jev `followup_eligible.noul ≥ 0.5` → boolean |
| Call 'MedSpa Lead Respond with RAG' | `executeWorkflow` | Invoke workflow 03 (if AI can handle) |
| Call 'Escalate MedSpa Lead to Human' | `executeWorkflow` | Invoke workflow 04 (if needs_human=true) |

### Jev Classification Schema
```json
{
  "model": "typesafe/jev-1.14",
  "questions": {
    "needs_human_review": { "type": "noul", ... },
    "escalation_category": { "type": "choice", ... },
    "followup_eligible": { "type": "noul", ... }
  }
}
```

### Output (via sub-workflows)
- **RAG Path**: Workflow 03 sends email, updates lead status
- **Escalation Path**: Workflow 04 posts to Slack, sends acknowledgment email, marks lead escalated

### Credentials
- `OpenRouter account` — Jev classification
- `MedSpa Lead DB` (PostgreSQL) — Fetch lead data

### Key Configuration
- **Thresholds**: `needs_human` > 0.2, `followup_eligible` ≥ 0.5
- **Categories**: 7 escalation categories + `none`
- **Confidence**: `abs(noul - 0.5) * 2` → 0-1 scale

### Testing
```bash
# Direct invocation via n8n API (requires lead_id from existing lead)
# Or test via workflow 01 webhook
```

---

## 03. Respond with RAG (`03-respond-with-rag.json`)

### Purpose
Automated customer response. Embeds inquiry, queries Pinecone knowledge base, uses LangChain AI Agent (Nemotron 3.5 Ultra) to generate contextual HTML email, sends via Gmail, updates lead in Postgres.

### Trigger
- **Execute Workflow Trigger** — Called by workflow 02 (when `needs_human=false`)

### Input
```typescript
{
  name: string;
  email: string;
  initial_inquiry: string;
  conversation_history: Array<Message>;
  lead_id: string;
  followup_eligible: boolean;
  gmail_message_id: string;
  gmail_thread_id: string;
}
```

### Nodes

| Node | Type | Purpose |
|------|------|---------|
| When Executed by Another Workflow | `executeWorkflowTrigger` | Receives input |
| AI Agent | `@n8n/n8n-nodes-langchain.agent` | LangChain agent with tools |
| OpenRouter Chat Model | `@n8n/n8n-nodes-langchain.lmChatOpenRouter` | Nemotron 3.5 Ultra (free) |
| Embeddings OpenAI1 | `@n8n/n8n-nodes-langchain.embeddingsOpenAi` | text-embedding-3-small (512d) |
| Pinecone Vector Store2 | `@n8n/n8n-nodes-langchain.vectorStorePinecone` | Retrieval tool (namespace: glow-aesthetics) |
| Code in JavaScript | `n8n-nodes-base.code` | HTML → plain text conversion |
| If | `if` | Check if `gmail_thread_id` empty (new email vs reply) |
| Send Response Email | `gmail` | New email (if no thread) |
| Reply to a message | `gmail` | Thread reply (if thread exists) |
| Update lead status | `postgres` | Update status, conversation_history, followup fields |

### AI Agent System Prompt (Key Guards)
- Must use "Knowledge base" tool for business-specific info
- Base answers exclusively on retrieved docs
- If info not found: respond exactly `"I cannot find the answer in the available resources."`
- HTML output only (no Markdown)
- No source attribution phrases ("According to the knowledge base...")
- Conversational, brief, clinic-representative tone

### Pinecone Configuration
- **Index**: `ai-agents-course`
- **Namespace**: `glow-aesthetics`
- **Top-K**: 10
- **Embedding**: text-embedding-3-small (512 dimensions)

### Output
- Email sent to customer (new or thread reply)
- Lead updated: `status='responded'`, `followup_stage=0`, `next_followup_at` set if eligible
- `conversation_history` appended with assistant response

### Credentials
- `OpenRouter account` — Nemotron 3.5 Ultra
- `OpenRouter (OpenAi)` — Embeddings
- `Pinecone account` — Vector store
- `Gmail account` (OAuth2) — Email send/reply
- `Postgres account` — Lead updates

### Testing
1. Create test lead in DB with `followup_eligible=true`
2. Invoke via workflow 02 with `needs_human=false`
3. Verify: Email received, lead status updated, followup scheduled

---

## 04. Escalate to Human (`04-escalate-to-human.json`)

### Purpose
Human handoff for high-value/high-risk inquiries. Posts categorized alert to Slack #customer-support, sends acknowledgment email to customer, marks lead as escalated in DB.

### Trigger
- **Execute Workflow Trigger** — Called by workflow 02 (when `needs_human=true`)

### Input
```typescript
{
  lead_id: string;
  email: string;
  name: string;
  phone: string;
  inquiry: string;
  conversation_history: Array<Message>;
  escalation_category: {
    choice: 'appointment_request' | 'medical_concern' | 'complaint' | 'refund_request' | 'human_requested' | 'other' | 'none'
  }
}
```

### Nodes

| Node | Type | Purpose |
|------|------|---------|
| When Executed by Another Workflow | `executeWorkflowTrigger` | Receives input |
| Switch | `switch` | 6 outputs based on `escalation_category.choice` |
| Edit Fields (×6) | `set` | Set `action_required` message per category |
| Notify #customer-support | `slack` | Post formatted alert to #customer-support |
| Send Escalation Email | `gmail` | Acknowledgment email to customer |
| Mark Lead as Escalated | `postgres` | `UPDATE leads SET escalated=true, followup_stage=3, status='escalated'` |

### Escalation Categories → Slack Actions

| Category | Slack `action_required` |
|----------|------------------------|
| `appointment_request` | "Please contact the customer to arrange an appointment." |
| `medical_concern` | "Please have a qualified team member review the customer's medical concern and follow up." |
| `complaint` | "Please review the customer's complaint and contact them to resolve the issue." |
| `refund_request` | "Please review the customer's refund request and follow up." |
| `human_requested` | "Please contact the customer personally, as they requested human assistance." |
| `other` | "Please review the customer's inquiry and determine the appropriate next steps." |

### Slack Message Format
```
🚨 CUSTOMER FOLLOW-UP REQUIRED

Customer Details
Name: [name]
Email: [email]
Phone: [phone]

Customer's Inquiry
[inquiry]

Action Required
[action_required]
```

### Output
- Slack notification in #customer-support
- Customer receives acknowledgment email
- Lead: `escalated=true`, `followup_stage=3`, `status='escalated'` (excluded from follow-up)

### Credentials
- `Slack account MedSpa` (OAuth2) — #customer-support
- `Gmail account` (OAuth2) — Acknowledgment email
- `MedSpa Lead DB` (PostgreSQL) — Escalation flag

### Testing
1. Create lead with inquiry triggering escalation (e.g., "I want to book an appointment for Friday")
2. Invoke workflow 02 → should route to escalation
3. Verify: Slack message posted, email sent, lead escalated in DB

---

## 05. Lead Reply Handler (`05-lead-reply-handler.json`)

### Purpose
Inbound email processing. Polls Gmail for unread replies, extracts customer message, finds matching lead by email + thread ID (only non-escalated), appends to conversation history, re-triggers classification.

### Trigger
- **Gmail Trigger**: Poll every minute, `q: "in:inbox -from:me"`, unread only

### Nodes

| Node | Type | Purpose |
|------|------|---------|
| Gmail Trigger | `gmailTrigger` | Poll unread inbox |
| Edit Fields | `set` | Extract `sender_email`, `email_subject`, `customer_message` (strips quoted text), `gmail_thread_id` |
| Find Matching Lead | `postgres` | `SELECT * FROM leads WHERE LOWER(email)=LOWER($1) AND gmail_thread_id=$2 AND escalated=FALSE LIMIT 1` |
| Only keep if it isn't escalated to a human | `filter` | Guard: `escalated=false` |
| Append Customer Reply | `postgres` | `UPDATE leads SET conversation_history ||= {role:'user', content, timestamp}, updated_at=NOW()` |
| Call 'Classify MedSpa Lead Inquiry' | `executeWorkflow` | Invoke workflow 02 with new inquiry + updated history + Gmail IDs |

### Key Logic
- **Thread matching**: Uses `gmail_thread_id` to link reply to original conversation
- **Escalation guard**: Skips if lead already escalated (human handling)
- **History append**: Atomic `jsonb_build_array` concatenation
- **Re-classification**: Full conversation history passed to Jev for context-aware decision

### Credentials
- `Gmail account` (OAuth2) — Trigger + thread/messsage IDs
- `Postgres account` — Lead lookup + history append
- `OpenRouter account` — Via workflow 02

### Testing
1. Send test email to monitored inbox replying to a thread from a non-escalated lead
2. Wait for poll (1 min) or manually execute trigger
3. Verify: Lead `conversation_history` updated, workflow 02 invoked

---

## 06. Follow-up Sequence (`06-followup-sequence.json`)

### Purpose
Automated nurture campaign. Hourly cron finds leads needing follow-up, sends staged emails (24h → 48h → stop), replies in same Gmail thread, respects rate limits.

### Trigger
- **Schedule Trigger**: Every hour

### Nodes

| Node | Type | Purpose |
|------|------|---------|
| Every Hour | `scheduleTrigger` | Hourly execution |
| Query Stale Leads | `postgres` | `SELECT * FROM leads WHERE followup_eligible=true AND escalated=false AND followup_stage<3 AND next_followup_at<=NOW()` |
| Split In Batches | `splitInBatches` | Process 1 lead at a time (rate limiting) |
| Check Follow-Up Stage | `if` | `followup_stage=0` → Stage 1; else → Stage check |
| Check Follow-up Stage 1 or 2 | `if` | `followup_stage=1` → Stage 2; `=2` → Stage 3 (stop) |
| Get a thread | `gmail` | Fetch Gmail thread by `gmail_thread_id` |
| Send Follow-up 1 (24h) | `gmail` (reply) | First follow-up email |
| Send Follow-up 2 (48h) | `gmail` (reply) | Second follow-up email |
| Update to Stage 1/2 | `postgres` | Increment `followup_stage`, set `next_followup_at` |
| Stop Follow-up (Stage 3) | `postgres` | `followup_stage=3`, `followup_eligible=false` |
| Wait 3s (Rate Limit) | `wait` | 3 second delay between emails |
| Limit 1 (Done) | `limit` | Signal batch complete |

### Follow-up Content

**Stage 1 (24h):**
> "Just checking in on your inquiry about our med spa services. We're happy to answer any questions you may have or help you explore your treatment options."

**Stage 2 (48h):**
> "Wanted to follow up one more time on your inquiry. If you're still interested, we'd love to chat. If not, no worries — we won't reach out again."

### Rate Limiting
- `SplitInBatches(reset: false)` → processes 1 item per loop
- `Wait(3s)` between each email send
- Effective rate: ~20 emails/minute (well under Gmail limits)

### Reset Logic
- Workflow 05 (Reply Handler) appends to `conversation_history`
- Next cron run: `followup_stage` still 0/1/2 but `next_followup_at` may be future
- **Manual reset needed**: Currently no auto-reset on reply — lead continues follow-up until stage 3 unless manually updated
- *Enhancement*: Add `followup_stage=0` reset in workflow 05 after history append

### Credentials
- `MedSpa Lead DB` (PostgreSQL) — Query + stage updates
- `Postgres account` — Stage updates (different credential in original)
- `Gmail account` (OAuth2) — Thread fetch + reply

### Testing
1. Create lead with `followup_eligible=true`, `escalated=false`, `followup_stage=0`, `next_followup_at=NOW() - INTERVAL '1 hour'`
2. Manually execute workflow
3. Verify: Stage 1 email sent, `followup_stage=1`, `next_followup_at=NOW() + 48h`
4. Wait/advance time → execute again → Stage 2
5. Execute again → Stage 3 (stop)

---

## 07. Knowledge Ingestion (`07-knowledge-ingestion.json`)

### Purpose
Automated, incremental Google Drive → Pinecone sync. Watches folder for new/updated files, extracts text, SHA256 hashes content, checks Google Sheets record manager, processes only new/changed files, upserts to Pinecone with metadata.

### Triggers
- **Google Drive Trigger (create)**: `fileCreated` on folder, poll every minute
- **Google Drive Trigger (update)**: `fileUpdated` on folder, poll every minute

### Nodes

| Node | Type | Purpose |
|------|------|---------|
| create / update | `googleDriveTrigger` | Watch folder for new/updated files |
| Search files and folders | `googleDrive` | List all files in folder (mimeType, id, name) |
| Loop Over Items | `splitInBatches` | Process 1 file at a time |
| nonDownloadableFile | `if` | Skip Google Sheets (mimeType = spreadsheet) |
| Download file | `googleDrive` | Download file, convert Google Docs → text/plain |
| Extract from File | `extractFromFile` | Extract text content |
| createHash | `crypto` (SHA256) | Hash extracted text content |
| searchRecordManger | `googleSheets` | Lookup `file_id` in record manager sheet |
| Switch | `switch` | 3 paths: New Document / Already processed / Updated Document |
| Prepare Pages (via Default Data Loader) | `@n8n/n8n-nodes-langchain.documentDefaultDataLoader` | Load docs with metadata (file_id, file_name, business_id) |
| Recursive Character Text Splitter | `@n8n/n8n-nodes-langchain.textSplitterRecursiveCharacterTextSplitter` | Chunk: 100 char overlap |
| Embeddings OpenAI | `@n8n/n8n-nodes-langchain.embeddingsOpenAi` | text-embedding-3-small (512d) |
| Pinecone Vector Store | `@n8n/n8n-nodes-langchain.vectorStorePinecone` | Upsert chunks (namespace: glow-aesthetics) |
| Delete existing document vectors | `httpRequest` (Pinecone API) | DELETE vectors by `file_id` filter (for updates) |
| Add to Record Manger | `googleSheets` (appendOrUpdate) | Record `id`, `file_name`, `hash_id` |

### Record Manager (Google Sheets)
| Column | Purpose |
|--------|---------|
| `id` | Google Drive fileId (primary key) |
| `file_name` | Human-readable name |
| `hash_id` | SHA256 of content (for change detection) |

### Processing Logic
```
FOR each file in Drive folder:
  1. Download + extract text
  2. hash = SHA256(text)
  3. Lookup file_id in Sheets
     ├─ NOT FOUND → New Document
     │    → Chunk → Embed → Upsert Pinecone
     │    → Record in Sheets (id, name, hash)
     ├─ FOUND, hash MATCHES → Already processed → SKIP
     └─ FOUND, hash DIFFERS → Updated Document
          → DELETE Pinecone vectors WHERE file_id = id
          → Chunk → Embed → Upsert Pinecone
          → UPDATE Sheets hash_id
```

### Metadata on Vectors
```json
{
  "file_id": "drive-file-id",
  "file_name": "document.pdf",
  "business_id": "glow_aesthetics",
  "pageNumber": 1,
  "chunkIndex": 0
}
```

### Credentials
- `Google Drive account` (OAuth2) — Triggers + file listing + download
- `Google Sheets account` (OAuth2) — Record manager read/write
- `Pinecone account` — Vector upsert
- `OpenRouter (OpenAi)` — Embeddings
- `Pinecone API Key` (HTTP Header Auth) — Vector deletion

### Testing
1. Add new PDF to watched Drive folder
2. Wait for trigger (1 min) or manually execute
3. Verify: Vectors in Pinecone `glow-aesthetics` namespace with `file_id` metadata
4. Update file → verify old vectors deleted, new ones inserted
5. Unchanged file → verify skipped (check Sheets hash unchanged)

---

## Credential Summary

| Credential | Workflows | Type |
|------------|-----------|------|
| `MedSpa Lead DB` (PostgreSQL) | 01, 02, 04 | PostgreSQL |
| `Postgres account` (PostgreSQL) | 03, 05, 06 | PostgreSQL |
| `OpenRouter account` | 02, 03, 04 | OpenRouter API |
| `OpenRouter (OpenAi)` | 03, 07 | OpenAI-compatible (embeddings) |
| `Pinecone account` | 03, 07 | Pinecone API |
| `Pinecone API Key` | 07 | HTTP Header Auth |
| `Gmail account` | 03, 04, 05, 06 | Gmail OAuth2 |
| `Slack account MedSpa` | 04 | Slack OAuth2 |
| `Google Drive account` | 07 | Google Drive OAuth2 |
| `Google Sheets account` | 07 | Google Sheets OAuth2 |
| `Groq API` | 01 | HTTP Header Auth |

---

*For credential setup instructions, see [credentials-guide.md](credentials-guide.md).*