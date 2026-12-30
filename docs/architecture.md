# Architecture Deep-Dive: MedSpa Lead Automation

## System Context

This document describes the technical architecture of a production-grade AI-powered lead management system for a medical aesthetics clinic (the Med Spa). The system is built as **7 modular n8n workflows** that communicate via `executeWorkflow` calls, forming a composable pipeline.

---

## 1. High-Level Data Flow

```mermaid
flowchart LR
    subgraph EXTERNAL["🔵 External Sources"]
        WEB["Website Form/API"]
        EMAIL["Customer Email Reply"]
    end

    subgraph INGESTION["🟢 Ingestion Layer"]
        WF01["01 Lead Ingestion\n(Webhook + Prompt Guard)"]
        WF05["05 Reply Handler\n(Gmail Trigger)"]
    end

    subgraph BRAIN["🟡 Classification Brain"]
        WF02["02 Classify Lead Inquiry\n(Jev LLM → Structured Output)"]
    end

    subgraph AUTOMATED["🟢 Automated Response"]
        WF03["03 Respond with RAG\n(Pinecone + Nemotron + Gmail)"]
    end

    subgraph ESCALATION["🔴 Human Escalation"]
        WF04["04 Escalate to Human\n(Slack + Email + DB Flag)"]
    end

    subgraph NURTURE["🟣 Follow-up Nurture"]
        WF06["06 Follow-up Sequence\n(Hourly Cron + Gmail Thread)"]
    end

    subgraph KNOWLEDGE["🔵 Knowledge Base Sync"]
        WF07["07 Knowledge Ingestion\n(Drive → Pinecone)"]
    end

    subgraph STORES["💾 Data Stores"]
        PG[("PostgreSQL\nleads table")]
        PC[("Pinecone\nglow-aesthetics namespace")]
        SLACK["Slack\n#customer-support"]
    end

    %% Main flow
    WEB --> WF01
    EMAIL --> WF05
    WF01 --> WF02
    WF05 --> WF02

    %% Classification branching
    WF02 -->|needs_human=false| WF03
    WF02 -->|needs_human=true| WF04

    %% Automated response
    WF03 --> PG
    WF03 --> PC
    WF03 -->|email| EMAIL

    %% Escalation
    WF04 --> PG
    WF04 --> SLACK
    WF04 -->|ack email| EMAIL

    %% Follow-up
    WF06 --> PG
    WF06 -->|thread reply| EMAIL
    WF05 -.->|resets followup_stage| WF06

    %% Knowledge base
    WF07 --> PC
    WF07 -.->|metadata| PG

    %% Pinecone shared
    PC -.->|RAG queries| WF03

    %% Styling
    classDef ext fill:#e3f2fd,stroke:#1976d2,color:#0d47a1
    classDef ing fill:#e8f5e9,stroke:#388e3c,color:#1b5e20
    classDef brain fill:#fff3e0,stroke:#f57c00,color:#e65100
    classDef auto fill:#e8f5e9,stroke:#388e3c,color:#1b5e20
    classDef esc fill:#fce4ec,stroke:#c2185b,color:#880e4f
    classDef nur fill:#f3e5f5,stroke:#7b1fa2,color:#4a148c
    classDef know fill:#e3f2fd,stroke:#1976d2,color:#0d47a1
    classDef store fill:#f5f5f5,stroke:#757575,color:#424242

    class WEB,EMAIL ext
    class WF01,WF05 ing
    class WF02 brain
    class WF03 auto
    class WF04 esc
    class WF06 nur
    class WF07 know
    class PG,PC,SLACK store
```

---

## 2. Workflow Contracts (Typed I/O)

Each workflow defines explicit input/output schemas via `workflowInputs.schema`. This enables:
- **Type safety** at composition time
- **Documentation** of expected data shapes
- **Validation** before execution

### 01 → 02: Lead Ingestion → Classification
```typescript
// 01 Output / 02 Input
interface ClassificationInput {
  lead_id: string;           // UUID from DB insert
  inquiry: string;           // Original customer message
  conversation_history: Array<{
    role: 'user' | 'assistant';
    content: string;
    timestamp: string;       // ISO 8601
  }>;
}
```

### 02 Output (Classification Result)
```typescript
interface ClassificationOutput {
  lead_id: string;
  needs_human: boolean;      // >0.2 threshold on Jev's noul
  confidence: number;        // 0-1, distance from 0.5 * 2
  reason: string;            // "Human review required" | "AI can handle"
  escalation_category:       // Only when needs_human=true
    | 'appointment_request'
    | 'medical_concern'
    | 'complaint'
    | 'refund_request'
    | 'human_requested'
    | 'other'
    | 'none';
  followup_eligible: boolean;// ≥0.5 threshold on Jev's noul
}
```

### 02 → 03: Classification → RAG Response
```typescript
interface RAGInput {
  name: string;
  email: string;
  initial_inquiry: string;
  conversation_history: Array<Message>;
  lead_id: string;
  followup_eligible: boolean;
  gmail_thread_id: string;
  gmail_message_id: string;
}
```

### 02 → 04: Classification → Escalation
```typescript
interface EscalationInput {
  lead_id: string;
  email: string;
  name: string;
  phone: string;
  inquiry: string;
  conversation_history: Array<Message>;
  escalation_category: ClassificationOutput['escalation_category'];
}
```

---

## 3. State Machines

### Lead Lifecycle (Postgres `leads` table)

```mermaid
stateDiagram-v2
    [*] --> CREATED: Ingestion (01)
    note right of CREATED
        status='active'
        followup_stage=0
        escalated=false
    end note

    CREATED --> RAG_RESPONSE: needs_human=false
    CREATED --> ESCALATED: needs_human=true
    CREATED --> NO_ACTION: invalid payload

    RAG_RESPONSE --> RESPONDED: Email sent
    note right of RESPONDED
        status='responded'
        followup_stage=0
        followup_eligible=?
    end note

    RESPONDED --> FOLLOWUP_S0: if followup_eligible

    state "Follow-up State Machine" as FSM {
        FOLLOWUP_S0 --> FOLLOWUP_S1: 24h cron → send email
        FOLLOWUP_S1 --> FOLLOWUP_S2: 48h cron → send email
        FOLLOWUP_S2 --> FOLLOWUP_S3: 48h cron → stop
        FOLLOWUP_S3 --> [*]: followup_eligible=false
    }

    FOLLOWUP_S0: New lead, awaiting 1st follow-up
    FOLLOWUP_S1: 24h sent, awaiting 2nd
    FOLLOWUP_S2: 48h sent, final
    FOLLOWUP_S3: Stopped (no more emails)

    ESCALATED --> HUMAN_HANDLING: Slack + Email + DB flag

    %% Reply handler resets follow-up
    FOLLOWUP_S0 --> FOLLOWUP_S0: Reply received → reset stage=0
    FOLLOWUP_S1 --> FOLLOWUP_S0: Reply received → reset stage=0
    FOLLOWUP_S2 --> FOLLOWUP_S0: Reply received → reset stage=0

    classDef start fill:#1976d2,stroke:#1565c0,color:#ffffff
    classDef response fill:#388e3c,stroke:#2e7d32,color:#ffffff
    classDef escalation fill:#c2185b,stroke:#ad1457,color:#ffffff
    classDef followup fill:#7b1fa2,stroke:#6a1b9a,color:#ffffff
    classDef end fill:#757575,stroke:#616161,color:#ffffff

    class CREATED start
    class RAG_RESPONSE,RESPONDED response
    class ESCALATED,HUMAN_HANDLING escalation
    class FOLLOWUP_S0,FOLLOWUP_S1,FOLLOWUP_S2,FOLLOWUP_S3 followup
    class NO_ACTION end
```

**Follow-up Stages:**
| Stage | `followup_stage` | `next_followup_at` | Action |
|-------|------------------|-------------------|--------|
| 0 (New) | 0 | `NOW() + 24h` | Awaiting first follow-up |
| 1 (24h sent) | 1 | `NOW() + 48h` | First follow-up sent |
| 2 (48h sent) | 2 | `NOW() + 48h` | Second follow-up sent |
| 3 (Stop) | 3 | `NULL` | `followup_eligible=false`, no more emails |

**Escalation** sets: `escalated=true`, `followup_stage=3`, `status='escalated'` — removes from follow-up query.

---

## 4. Idempotency & Deduplication Strategies

### Knowledge Ingestion (Workflow 07)

| Layer | Mechanism | Purpose |
|-------|-----------|---------|
| **File Identity** | Google Drive `fileId` (immutable) | Unique key across renames/moves |
| **Content Identity** | SHA256 hash of extracted text | Detects actual content changes |
| **Record Manager** | Google Sheets: `id`, `file_name`, `hash_id` | Persistent tracker across runs |
| **Vector Deduplication** | Pinecone `filter: { file_id: { $eq: "..." } }` | Deletes old vectors before re-insert |

**Processing Logic:**
```
FOR each file in Drive folder:
  1. Download → extract text
  2. Compute SHA256(content)
  3. Lookup file_id in Sheets record manager
     ├─ NOT FOUND → "New Document" → chunk → embed → upsert → record in Sheets
     ├─ FOUND, hash MATCHES → "Already processed" → SKIP
     └─ FOUND, hash DIFFERS → "Updated Document"
          → DELETE vectors by file_id filter
          → chunk → embed → upsert → UPDATE hash in Sheets
```

### Lead Ingestion (Workflow 01)
- **Webhook deduplication**: Not implemented at workflow level (relies on upstream)
- **DB constraint**: `email` + `gmail_thread_id` unique in reply handler (Workflow 05)

### Conversation History (All Workflows)
- **Atomic append**: Single Postgres `UPDATE` with `jsonb_build_array` — no read-modify-write race
- **Structure**: `jsonb` array of `{ role, content, timestamp }`

---

## 5. Rate Limiting & Operational Patterns

### Gmail API (Workflows 03, 04, 05, 06)
```typescript
// Pattern: SplitInBatches(1) + Wait(3s) between each item
SplitInBatches(options: { reset: false })  // Process 1 item at a time
    │
    ▼
Wait(amount: 3, unit: 'seconds')  // 20 req/min = well under Gmail limits
    │
    ▼
Gmail Node (send/reply)
    │
    ▼
Loop back to SplitInBatches
```

### Pinecone Vector Deletion (Workflow 07)
- Direct HTTP API call (n8n Pinecone node lacks delete-by-filter)
- Uses `httpHeaderAuth` with Pinecone API Key
- Endpoint: `POST /vectors/delete` with namespace + metadata filter

---

## 6. Error Handling Patterns

| Pattern | Workflows | Implementation |
|---------|-----------|----------------|
| **Prompt Injection Guard** | 01 | Groq Llama Prompt Guard 2 → Filter (score < 0.5) → only clean payloads proceed |
| **Escalation Guard** | 02, 05 | Filter: `escalated=false` before re-classification |
| **Empty Thread Guard** | 03 | IF: `gmail_thread_id` empty → send new email; ELSE → reply in thread |
| **Batch Completion Signal** | 06, 07 | `Limit 1 (Done)` node after SplitInBatches exhausts |
| **Graceful Degradation** | 03 | AI Agent system prompt: "If info not found, respond exactly: 'I cannot find the answer...'" |

**Missing (Future Enhancement):**
- No global `errorWorkflow` linked — each workflow relies on node-level filters
- No dead-letter queue for failed `executeWorkflow` calls
- No retry logic on transient DB/API failures

---

## 7. Multi-Environment Deployment

### Configuration Strategy
| Environment | Approach |
|-------------|----------|
| **Development** | Separate n8n instance, test DB, Pinecone `dev-glow-aesthetics` namespace |
| **Staging** | Separate n8n instance, staging DB, Pinecone `staging-glow-aesthetics` |
| **Production** | Main n8n instance, prod DB, Pinecone `glow-aesthetics` |

### Environment Variables (per n8n instance)
```bash
# Database
POSTGRES_HOST=...
POSTGRES_DB=medspa_leads
POSTGRES_USER=...
POSTGRES_PASSWORD=...

# Pinecone
PINECONE_INDEX=ai-agents-course
PINECONE_NAMESPACE=glow-aesthetics  # or dev-/staging-
PINECONE_API_KEY=...

# OpenRouter
OPENROUTER_API_KEY=...

# Gmail/Slack/Google OAuth
# Configured via n8n credential UI (not env vars)
```

### Promotion Flow
1. Export workflows from dev n8n
2. Update credential references (handled by n8n on import if credential names match)
3. Import to staging → test end-to-end
4. Import to production → activate in order (03, 04, 07, 05, 06, 02, 01)

---

## 8. Observability & Monitoring

### Current State
- **n8n Execution Logs**: Manual review in n8n UI
- **Webhook Health**: Test URL available for 01
- **Slack Alerts**: Only for escalations (workflow 04)

### Recommended Enhancements
| Metric | Implementation |
|--------|----------------|
| **Lead Volume** | Postgres query + Grafana dashboard |
| **Classification Distribution** | Log Jev outputs → analyze `needs_human` / `escalation_category` ratios |
| **RAG Quality** | Sample conversations + human eval (accuracy, hallucination rate) |
| **Follow-up Conversion** | Track `status` transitions: `active` → `responded` → `converted` |
| **Knowledge Freshness** | Drive trigger latency + Pinecone vector count over time |
| **Error Rate** | n8n execution status webhook → external monitoring (Datadog, etc.) |

---

## 9. Security Considerations

| Layer | Measures |
|-------|----------|
| **Input Validation** | Prompt Guard (01), Filter nodes (01, 05) |
| **Credential Isolation** | Separate credential per service; no shared secrets in workflow JSON |
| **Data Encryption** | TLS in transit (n8n → APIs); Postgres TLS; Pinecone TLS |
| **Access Control** | n8n RBAC for workflow edit/execute; Google/Slack OAuth scopes minimized |
| **PII Handling** | Lead data in Postgres (encrypted at rest); conversation history includes customer messages |
| **Audit Trail** | `conversation_history` JSONB + `updated_at` on every state change |

---

## 10. Scalability Limits & Mitigations

| Component | Current Limit | Mitigation |
|-----------|---------------|------------|
| **n8n Execution** | Single-threaded per workflow | Horizontal scaling via n8n queue mode (Redis + workers) |
| **Postgres** | Connection pool (default 10) | PgBouncer; read replicas for analytics |
| **Pinecone** | 100k vectors/index (starter) | Upgrade tier; namespace sharding |
| **Gmail API** | 250 quota units/user/sec | SplitInBatches + Wait; service account with domain-wide delegation |
| **OpenRouter** | Rate limits per model | Model fallback; request queuing |
| **Google Drive/Sheets** | 100 req/100 sec/user | Batch operations; exponential backoff |

---

## 11. Technology Stack Summary

| Category | Technology | Version/Details |
|----------|------------|-----------------|
| **Orchestration** | n8n | Self-hosted / Cloud |
| **Database** | PostgreSQL | 14+ (jsonb, gen_random_uuid) |
| **Vector Store** | Pinecone | Serverless, namespace `glow-aesthetics` |
| **LLM Gateway** | OpenRouter | Unified API for multiple models |
| **Classification Model** | Jev (typesafe/jev-1.14) | Structured output: noul, choice |
| **Generation Model** | Nemotron 3.5 Ultra | Via OpenRouter, free tier |
| **Embeddings** | text-embedding-3-small (512d) | Via OpenRouter OpenAI-compatible |
| **Embeddings (Ingestion)** | Nemotron 3 Embed 1B | Via OpenRouter, free tier |
| **Prompt Guard** | Llama Prompt Guard 2 86M | Via Groq, free tier |
| **Email** | Gmail API | OAuth2, thread-aware replies |
| **Chat/Alerts** | Slack API | OAuth2, #customer-support channel |
| **Knowledge Source** | Google Drive + Sheets | OAuth2, folder watch + record manager |
| **Chunking** | RecursiveCharacterTextSplitter | 100 char overlap, LangChain |
| **Scheduling** | n8n Cron | Hourly (workflow 06) |
| **Triggers** | Webhook, Gmail, Drive, Schedule | Native n8n triggers |

---

*This architecture document reflects the system as of December 2026. For implementation details per workflow, see [workflow-overview.md](workflow-overview.md).*