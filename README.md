# MedSpa Lead Automation — AI-Powered Customer Engagement Pipeline

[![n8n](https://img.shields.io/badge/n8n-workflow-orange?logo=n8n)](https://n8n.io)
[![LangChain](https://img.shields.io/badge/LangChain-RAG-blue?logo=langchain)](https://langchain.com)
[![Pinecone](https://img.shields.io/badge/Pinecone-Vector_DB-0099FF?logo=pinecone)](https://pinecone.io)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Database-336791?logo=postgresql)](https://postgresql.org)
[![OpenRouter](https://img.shields.io/badge/OpenRouter-LLM_Gateway-purple)](https://openrouter.ai)
[![Gmail API](https://img.shields.io/badge/Gmail-API-EA4335?logo=gmail)](https://developers.google.com/gmail)
[![Slack API](https://img.shields.io/badge/Slack-API-4A154B?logo=slack)](https://api.slack.com)
[![Google Drive](https://img.shields.io/badge/Google_Drive-API-4285F4?logo=googledrive)](https://developers.google.com/drive)

> **Production-grade n8n automation** for a medical spa (Glow Aesthetics) that handles the complete lead lifecycle: **ingestion → classification → automated RAG response OR human escalation → follow-up nurture → knowledge base sync**. Built with modular workflows, structured LLM outputs, idempotent data pipelines, and operational best practices.

---

## 🎯 Project Overview

This repository contains **7 modular n8n workflows** that form a complete AI-powered lead management system for a medical aesthetics clinic. The system automates 80%+ of customer inquiries while intelligently escalating high-value/high-risk conversations to human staff.

### Business Problem
- Med spas receive high volumes of inquiries (pricing, treatments, booking, medical questions)
- Manual response doesn't scale; generic bots frustrate customers
- Need: **Accurate, contextual responses** for FAQs + **Human handoff** for bookings/complaints/medical concerns

### Solution Architecture
```
┌─────────────┐    ┌──────────────┐    ┌──────────────────┐    ┌─────────────────┐
│  Webhook/   │───▶│  Classify    │───▶│  RAG Response    │    │  Human          │
│  Email      │    │  (Jev LLM)   │    │  (Nemotron +     │    │  Escalation     │
│  Ingestion  │    │  Structured  │    │   Pinecone)      │    │  (Slack +       │
└─────────────┘    │  Output)     │    └──────────────────┘    │   Email + DB)   │
                   └──────┬───────┘              ▲               └────────┬────────┘
                          │                      │                    ▲
                   ┌──────▼───────┐    ┌─────────┴─────────┐    ┌──────┴──────┐
                   │ Follow-up    │    │ Knowledge Base  │    │ Inbound     │
                   │ Sequence     │    │ Sync (Drive→    │    │ Reply       │
                   │ (Hourly Cron)│    │  Pinecone)      │    │ Handler     │
                   └──────────────┘    └─────────────────┘    └─────────────┘
```

---

## 🧠 Key Technical Highlights

| Area | Implementation |
|------|----------------|
| **LLM Classification** | OpenRouter **Jev (typesafe/jev-1.14)** with structured output (`noul`, `choice` types) — not prompt-engineered JSON |
| **RAG Pipeline** | Pinecone vector store + LangChain AI Agent + Nemotron 3.5 Ultra + strict anti-hallucination system prompt |
| **Model Routing** | Different models per task: Jev (classification), Nemotron (generation), text-embedding-3-small (embeddings), Nemotron-3-embed (ingestion) |
| **Idempotency** | SHA256 content hashing + Google Sheets record manager + `ON CONFLICT` upserts + vector deletion by `file_id` |
| **Incremental Sync** | Drive triggers → hash comparison → only new/changed files processed → old vectors deleted before re-insert |
| **Conversation Memory** | Full history in Postgres `jsonb`, appended atomically per turn, passed to classifier & RAG agent |
| **Rate Limiting** | `SplitInBatches` + 3s `Wait` for Gmail API (not "hope it works") |
| **Prompt Injection Defense** | Groq Llama Prompt Guard 2 **before** any LLM sees user input |
| **Human Escalation** | Categorized Slack alerts (6 categories) + acknowledgment email + DB state machine |
| **Follow-up State Machine** | 3-stage nurture (24h → 48h → stop) with Gmail thread continuity + auto-reset on reply |

---

## 📁 Repository Structure

```
medspa-lead-automation/
├── workflows/                    # 7 modular n8n workflows (import in order)
│   ├── 01-lead-ingestion.json           # Webhook entry + prompt guard + DB insert → classify
│   ├── 02-classify-lead-inquiry.json    # Jev LLM classification → routes to RAG or escalate
│   ├── 03-respond-with-rag.json         # RAG response via Pinecone + Nemotron + Gmail + DB update
│   ├── 04-escalate-to-human.json        # Slack #customer-support + email + DB escalation flag
│   ├── 05-lead-reply-handler.json       # Gmail trigger → find lead → append history → re-classify
│   ├── 06-followup-sequence.json        # Hourly cron → staged nurture (24h/48h/stop) + thread reply
│   └── 07-knowledge-ingestion.json      # Drive triggers → SHA256 dedup → Pinecone upsert + Sheets tracker
├── docs/
│   ├── architecture.md              # Deep-dive: data flow, state machines, idempotency patterns
│   ├── workflow-overview.md         # One-page per workflow: I/O, nodes, credentials, testing
│   └── credentials-guide.md         # All 8 credential types with setup instructions
├── .github/workflows/validate.yml   # CI: validates workflow JSON against n8n schema
├── .gitignore
├── LICENSE                          # MIT
└── package.json                     # Validation script dependencies
```

---

## 🚀 Quick Start

### Prerequisites
- **n8n** (self-hosted via Docker/Kubernetes or [n8n Cloud](https://n8n.cloud))
- **PostgreSQL** database (for `leads` table)
- **Pinecone** index (namespace: `glow-aesthetics`)
- **API Credentials** (see [Credentials Guide](docs/credentials-guide.md))

### 1. Database Setup
```sql
-- Run in your PostgreSQL instance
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

CREATE INDEX idx_leads_followup ON leads (followup_eligible, escalated, followup_stage, next_followup_at);
CREATE INDEX idx_leads_email_thread ON leads (email, gmail_thread_id);
```

### 2. Import Workflows
In n8n: **Workflows → Import** → select all 7 JSON files from `workflows/` → **Import in numerical order** (01→07).

### 3. Configure Credentials
Create the following credential types in n8n (see [Credentials Guide](docs/credentials-guide.md)):
| Credential Type | Name in Workflows | Purpose |
|-----------------|-------------------|---------|
| PostgreSQL | `MedSpa Lead DB`, `Postgres account` | Leads table + general queries |
| OpenRouter API | `OpenRouter account` | Jev classification + Nemotron generation |
| OpenAI API (via OpenRouter) | `OpenRouter (OpenAi)` | Embeddings (text-embedding-3-small) |
| Pinecone API | `Pinecone account` | Vector store (RAG + knowledge sync) |
| Pinecone API Key (Header Auth) | `Pinecone API Key` | Direct vector deletion |
| Gmail OAuth2 | `Gmail account` | Send/reply emails |
| Slack OAuth2 | `Slack account MedSpa` | #customer-support notifications |
| Google Drive OAuth2 | `Google Drive account` | Knowledge base folder watch |
| Google Sheets OAuth2 | `Google Sheets account` | Record manager (hash tracking) |
| HTTP Header Auth (Groq) | `Groq API` | Prompt Guard injection detection |

### 4. Activate Workflows
Activate in this order:
1. **03-respond-with-rag** (active responder)
2. **04-escalate-to-human** (active escalation)
3. **07-knowledge-ingestion** (Drive triggers)
4. **05-lead-reply-handler** (Gmail polling)
5. **06-followup-sequence** (hourly cron)
6. **02-classify-lead-inquiry** (called by others)
7. **01-lead-ingestion** (webhook entry point)

### 5. Test End-to-End
```bash
# POST to webhook (replace with your n8n webhook URL)
curl -X POST https://your-n8n.domain/webhook/lead \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Jane Doe",
    "email": "jane@example.com",
    "phone": "+15551234567",
    "message": "What are your Botox prices and do you offer consultations?"
  }'
```
Expected: Lead created in DB → Classified as `needs_human=false` → RAG response emailed → Follow-up scheduled.

---

## 📊 Workflow Catalog

| # | Workflow | Trigger | Status | Key Technologies |
|---|----------|---------|--------|------------------|
| 01 | **Lead Ingestion** | Webhook `POST /webhook/lead` | Inactive* | Groq Prompt Guard, Postgres, executeWorkflow |
| 02 | **Classify Lead Inquiry** | Called by 01, 05 | Inactive* | **Jev (typesafe/jev-1.14)**, structured output, Merge, Switch |
| 03 | **Respond with RAG** | Called by 02 | **Active** | Pinecone, LangChain Agent, Nemotron 3.5, Gmail, Postgres |
| 04 | **Escalate to Human** | Called by 02 | **Active** | Slack, Gmail, Postgres, Switch (6 categories) |
| 05 | **Lead Reply Handler** | Gmail Trigger (poll) | Inactive* | Gmail Trigger, Postgres upsert, executeWorkflow |
| 06 | **Follow-up Sequence** | Schedule (hourly) | Inactive* | Cron, SplitInBatches, Wait, Gmail thread reply |
| 07 | **Knowledge Ingestion** | Drive `fileCreated`/`fileUpdated` | Inactive* | Drive Trigger, SHA256, Sheets, Pinecone upsert/delete |

> *Inactive = Ready to activate. Core production paths (03, 04) are active; supporting pipelines activate when full system goes live.

---

## 🏗️ Architecture Deep-Dive

See [docs/architecture.md](docs/architecture.md) for:
- Complete data flow diagrams
- State machine definitions (`followup_stage`, `escalated`, `status`)
- Idempotency & deduplication strategies
- Error handling & operational patterns
- Multi-environment deployment (dev/staging/prod)

---

## 🔐 Credentials & Security

**Never commit real credentials.** All workflow JSONs use `{{ CREDENTIAL_* }}` placeholders.

See [docs/credentials-guide.md](docs/credentials-guide.md) for:
- Step-by-step setup for each credential type
- Required OAuth scopes
- Environment variable mapping for CI/CD
- Rotation best practices

---

## 🧪 Testing & Validation

```bash
# Install validation dependencies
npm install

# Validate all workflow JSONs against n8n schema
npm run validate
```

GitHub Actions runs this on every push (see `.github/workflows/validate.yml`).

---

## 📈 Portfolio Talking Points

When discussing this project in interviews:

1. **"I built a modular n8n system with 7 composable workflows"** — not a monolith; each workflow is a reusable function with typed I/O
2. **"Used Jev for structured LLM classification instead of prompt-engineered JSON"** — eliminates parsing errors, enables confidence scoring
3. **"Designed for production Day 2: idempotency, rate limits, injection guard, escalation context"** — not just a prototype
4. **"RAG with strict anti-hallucination guardrails + conversation memory"** — real-world LLM deployment patterns
5. **"Incremental knowledge sync with SHA256 dedup + vector cleanup"** — data engineering rigor
6. **"Multi-model routing: right model for right job (cost/latency/quality)"** — LLM ops maturity

---

## 📄 License

MIT License — see [LICENSE](LICENSE) for details.

---

## 🤝 Connect

Built by **Taimoor Ali** — AI Automation Engineer

- GitHub: [@yourusername](https://github.com/yourusername)
- LinkedIn: [yourprofile](https://linkedin.com/in/yourprofile)
- Email: taimoorali202@gmail.com

> *This project demonstrates production-grade AI automation engineering. Open to opportunities in LLMOps, AI Automation, and Solutions Architecture roles.*