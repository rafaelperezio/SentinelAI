> **Status:** Active development — Phase 1 (Core Ingestion API & AWS CDK Messaging Stack).
# SentinelAI — Event-Driven Incident Triage & AWS Observability Pipeline

SentinelAI is an asynchronous, cloud-native backend pipeline that ingests microservice alerts and error webhooks, correlates them against historical incidents using Retrieval-Augmented Generation (RAG), and produces structured root-cause diagnoses and mitigation runbooks.

Architected with **Clean Architecture (Ports & Adapters)**, **AWS CDK (TypeScript)**, and **100% native AWS Observability** powered by **Amazon CloudWatch** (structured JSON logs + Embedded Metric Format) and **AWS X-Ray** distributed tracing.

---

## Architecture

```mermaid
flowchart LR
    A[Microservices / Simulator] -->|POST /v1/incidents| B(API Gateway\nX-Ray Active)
    B --> C[NestJS API\nValidation + Idempotency]
    C -->|Conditional PutItem + TTL| D[(DynamoDB\nIdempotency Table)]
    C -->|SendMessage| E[(SQS Queue)]
    E -.->|maxReceiveCount: 3| F[(SQS DLQ)]
    E -->|Batch Event Source| G[Python Triage Worker\nReportBatchItemFailures]
    G -->|Cosine Search / HNSW| H[(PostgreSQL + pgvector)]
    G -->|Structured Output + Fallback| I[LLM Provider]
    G -->|Alert / Runbook| J[Slack / GitHub Issue]
    C & G -->|JSON Logs + EMF Metrics| K[(AWS CloudWatch)]
    B & C & G -->|Distributed Traces| L[(AWS X-Ray Service Map)]
```

### Request Flow

**Ingestion (services/api):** Accepts incident webhooks (POST /v1/incidents), validates payloads with strict schemas, enforces idempotency via DynamoDB conditional writes (24h TTL), and enqueues events into SQS.

**Asynchronous Decoupling (SQS + DLQ):** Buffers traffic spikes and protects downstream LLM and database layers. Uses ReportBatchItemFailures so only failed messages are retried.

**AI Triage (services/triage-worker):** Generates embeddings, retrieves similar historical incidents from PostgreSQL (pgvector HNSW index), runs structured LLM analysis with automatic model fallback, persists results, and dispatches alerts.

**Native AWS Observability (CloudWatch + X-Ray):** Every invocation emits structured JSON logs, CloudWatch EMF custom metrics, and active AWS X-Ray traces correlated via traceId.

### Tech Stack

| Layer | Technology |
|---|---|
| Infrastructure as Code | AWS CDK (TypeScript) |
| Ingestion & Core API | NestJS, TypeScript (strict), Zod |
| AI Triage Worker & Evals | Python 3.12, Pydantic, psycopg, pgvector, OpenAI SDK |
| Messaging & State | Amazon API Gateway, Amazon SQS (+ DLQ), Amazon DynamoDB |
| Vector Database | PostgreSQL 16 + pgvector (HNSW cosine index) |
| Observability (100% AWS) | Powertools for AWS Lambda (TS & Python), CloudWatch Logs & EMF, AWS X-Ray |
| Local Development | Docker Compose |

### Observability Design (AWS CloudWatch & X-Ray)

Both the NestJS API and the Python worker share a unified Observability Facade wrapping Powertools for AWS Lambda (logger, metrics, tracer):

**Amazon CloudWatch Logs (Structured JSON):** Automatically injects serviceName, requestId, functionName, eventId, and the root AWS X-Ray traceId into every log line for instant CloudWatch Logs Insights queries.

**Amazon CloudWatch Metrics (EMF — Embedded Metric Format):** Emits custom metrics asynchronously through stdout logs with zero extra PutMetricData latency or API cost.

**Core metrics:** IncidentsAccepted, DuplicateEventsFiltered, EnqueueLatencyMs, LLMLatencyMs, TriageSuccess, TriageFailed, and ColdStart.

**AWS X-Ray (Distributed Tracing):** Tracing.ACTIVE enabled on API Gateway, Lambda functions, and all AWS SDK v3 clients (DynamoDBClient, SQSClient).

Custom subsegments wrap database/vector queries (pgvector) and LLM API calls, capturing latency, errors, annotations (serviceName, severity), and metadata while keeping captureResponse: false by default to prevent leaking sensitive payloads.

**CloudWatch Alarms:** Alerts on DLQ depth (ApproximateNumberOfMessagesVisible > 0), Lambda error rates, and elevated p95 latency.

## Project Structure

```text
sentinel-ai/
├── infra/                              # AWS CDK (TypeScript)
│   ├── bin/sentinel-ai.ts
│   └── lib/
│       ├── messaging-stack.ts          # SQS, DLQ, DynamoDB (idempotency + TTL)
│       ├── api-stack.ts                # API Gateway + NestJS API
│       └── worker-stack.ts             # Python Lambda + SQS event source + X-Ray
│
├── services/
│   ├── api/                            # NestJS (Hexagonal / Clean Architecture)
│   │   └── src/
│   │       ├── domain/                 # Entities, errors, and port interfaces
│   │       ├── application/            # Use cases (IngestIncidentUseCase)
│   │       ├── infrastructure/         # Adapters (Observability facade, SQS, DynamoDB)
│   │       └── presentation/           # HTTP Controllers
│   │
│   └── triage-worker/                  # Python (Clean Architecture)
│       ├── src/
│       │   ├── domain/                 # Domain models & Protocols
│       │   ├── application/            # TriageIncidentUseCase
│       │   ├── infrastructure/         # pgvector repo, LLM fallback, Powertools, notifier
│       │   └── handler.py              # Lambda entrypoint (SQS BatchProcessor)
│       └── requirements.txt
│
├── evals/                              # Automated AI evaluation suite
│   ├── dataset.json
│   └── run_evals.py
├── db/
│   └── init.sql                        # PostgreSQL schema, pgvector extension & HNSW index
└── docker-compose.yml
```

## Architecture Decision Records (ADRs)

### ADR 001: Native AWS CloudWatch & X-Ray over Third-Party Platforms

**Decision:** Standardize on CloudWatch Logs, CloudWatch EMF Metrics, and AWS X-Ray via Powertools for AWS Lambda rather than external observability vendors.

**Rationale:** Eliminates third-party vendor setup, reduces outbound network overhead from Lambda invocations, aligns with the AWS Well-Architected Serverless Lens, and keeps trace correlation native inside AWS.

### ADR 002: Hybrid TypeScript (NestJS) + Python Architecture

**Decision:** Use NestJS/TypeScript for the ingestion API and Python for the asynchronous AI worker and evaluation suite.

**Rationale:** NestJS enforces strict contracts, dependency injection, and Clean Architecture at the HTTP boundary; Python provides the strongest ecosystem for embeddings, pgvector, structured LLM outputs, and automated evals.

### ADR 003: DynamoDB for Idempotency vs. PostgreSQL for RAG

**Decision:** Use DynamoDB conditional writes (attribute_not_exists) with a 24-hour TTL for webhook deduplication, and PostgreSQL (pgvector) for incident storage and semantic search.

**Rationale:** Idempotency checks sit on the hot ingestion path and require predictable single-digit millisecond latency without adding connection pool pressure to PostgreSQL.

### ADR 004: SQS Buffering + Partial Batch Failures

**Decision:** Decouple ingestion from LLM analysis using SQS with a Dead-Letter Queue (maxReceiveCount: 3) and ReportBatchItemFailures.

**Rationale:** LLM API calls have variable latency and transient failures. Returning 202 Accepted immediately protects callers, and partial batch reporting avoids reprocessing healthy messages when one item fails.

## Local Development

```bash
# 1. Start PostgreSQL with pgvector
docker compose up -d

# 2. Run NestJS API
cd services/api && npm install && npm run start:dev

# 3. Set up Python Triage Worker
cd services/triage-worker && python3 -m venv .venv && source .venv/bin/activate && pip install -r requirements.txt

# 4. Deploy Infrastructure with AWS CDK
cd infra && npm install && npx cdk deploy --all
```

## AI Evaluation Suite (evals/)

Run the evaluation suite against the synthetic incident dataset to measure schema adherence, root-cause accuracy, and p95 latency before deploying prompt or model changes:

```bash
python evals/run_evals.py
```

## License

MIT