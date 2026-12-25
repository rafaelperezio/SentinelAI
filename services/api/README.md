
# SentinelAI — Ingestion API (`services/api`)

The Ingestion API is the HTTP entry point for **SentinelAI**. Its sole responsibility is to accept incident webhooks reliably, enforce strict payload validation and idempotency, emit native AWS telemetry, and decouple downstream AI analysis by enqueueing valid events into Amazon SQS.

It deliberately **does not** run LLM inference or talk to PostgreSQL directly—keeping request latency predictable and protecting downstream resources from traffic spikes.

---

## Architecture (Hexagonal / Ports & Adapters)

Dependencies always point inward:

```text
presentation  -->  application  -->  domain  <--  infrastructure


services/api/src/
├── domain/                       # Pure business logic (zero framework/SDK deps)
│   ├── entities/
│   │   └── incident.entity.ts    # Incident entity & versioned SQS message mapper
│   ├── errors/
│   │   └── domain.errors.ts      # DomainError, InvalidIncidentError, DuplicateIncidentError
│   ├── ports/
│   │   ├── idempotency.port.ts   # tryAcquire(eventId, ttlSeconds): Promise<boolean>
│   │   ├── incident-queue.port.ts# enqueue(message: IncidentQueueMessage): Promise<void>
│   │   ├── observability.port.ts # Logs, EMF metrics, X-Ray subsegments, traceId
│   │   └── index.ts
│   └── index.ts
│
├── application/                  # Use cases & validation contracts
│   ├── dtos/
│   │   └── ingest-incident.dto.ts# Zod v4 schema (IngestIncidentSchema)
│   └── use-cases/
│       ├── ingest-incident.use-case.ts
│       └── ingest-incident.use-case.spec.ts
│
├── infrastructure/               # Concrete AWS & framework adapters
│   ├── observability/
│   │   └── aws-observability.adapter.ts  # Powertools (Logger, Metrics EMF, Tracer X-Ray)
│   ├── persistence/
│   │   └── dynamo-idempotency.adapter.ts # [Pending] DynamoDB PutCommand + TTL
│   └── messaging/
│       └── sqs-incident-queue.adapter.ts # [Pending] SQS SendMessageCommand
│
└── presentation/                 # HTTP layer
    └── incidents.controller.ts   # [Pending] POST /v1/incidents
```

### Design Rules

Strict ESM ("type": "module"): Node 24 + TypeScript 6. All relative imports require explicit .js extensions and directory imports require /index.js.

Dependency Rule: domain/ has zero imports from NestJS, Zod, AWS SDK v3, or Powertools.

DI Tokens: Ports expose Symbol tokens (IDEMPOTENCY_PORT, INCIDENT_QUEUE_PORT, OBSERVABILITY_PORT) so NestJS can inject adapters without polluting the domain layer.

Testability: Business logic is tested in milliseconds with Vitest using in-memory mocks.

## Request Flow (`POST /v1/incidents`)

```mermaid
sequenceDiagram
    autonumber
    actor Client as Microservice / Monitor
    participant Ctrl as IncidentsController
    participant Zod as IngestIncidentSchema
    participant UC as IngestIncidentUseCase
    participant Obs as AwsObservabilityAdapter
    participant DDB as DynamoIdempotencyAdapter
    participant SQS as SqsIncidentQueueAdapter

    Client->>Ctrl: POST /v1/incidents (JSON)
    Ctrl->>Zod: safeParse(body)
    alt Invalid payload
        Zod-->>Ctrl: ZodError
        Ctrl-->>Client: 400 Bad Request
    else Valid payload
        Ctrl->>UC: execute(dto)
        UC->>Obs: annotate(serviceName, severity)
        UC->>Obs: traceAsync("idempotency.tryAcquire")
        Obs->>DDB: tryAcquire(eventId, 86400)
        alt Duplicate (ConditionalCheckFailedException)
            DDB-->>UC: false
            UC->>Obs: addMetric("DuplicateEventsFiltered", Count, 1)
            UC->>Obs: flush()
            UC-->>Ctrl: { status: "duplicate", eventId }
            Ctrl-->>Client: 202 Accepted
        else New incident
            DDB-->>UC: true
            UC->>UC: Incident.create(dto) + toQueueMessage(traceId)
            UC->>Obs: traceAsync("sqs.enqueueIncident")
            Obs->>SQS: enqueue(message)
            SQS-->>UC: void
            UC->>Obs: addMetric("IncidentsAccepted", Count, 1)
            UC->>Obs: flush()
            UC-->>Ctrl: { status: "accepted", incidentId, eventId }
            Ctrl-->>Client: 202 Accepted
        end
    end
```

## HTTP Contract (`POST /v1/incidents`)

### Request Body

```json
{
  "eventId": "evt_01JFK89QXZ4M2N7P",
  "source": "cloudwatch",
  "serviceName": "payments-api",
  "severity": "P1",
  "title": "High 5xx error rate detected on /v1/charges",
  "description": "Error rate exceeded 15% over 5 consecutive minutes.",
  "timestamp": "2026-12-25T21:30:00Z",
  "environment": "production",
  "metadata": {
    "region": "us-east-1",
    "errorCode": "HTTP_504_GATEWAY_TIMEOUT"
  }
}
```

| Field | Type | Required | Constraints |
|---|---|---|---|
| eventId | string | Yes | Trimmed, 1–128 chars (idempotency key) |
| source | string | Yes | Trimmed, 1–64 chars (normalized lowercase) |
| serviceName | string | Yes | Trimmed, 1–100 chars (normalized lowercase) |
| severity | enum | Yes | P1 \| P2 \| P3 \| P4 |
| title | string | Yes | Trimmed, 1–200 chars |
| description | string | Yes | Trimmed, 1–4000 chars |
| timestamp | string | Yes | Valid ISO-8601 datetime (z.iso.datetime()) |
| environment | string | No | Trimmed, 1–32 chars (defaults to `"production"`) |
| metadata | object | No | `Record<string, unknown>` for raw provider context |

### Responses

**202 Accepted — New incident validated, reserved in DynamoDB, and enqueued to SQS**

```json
{
  "status": "accepted",
  "incidentId": "<uuid>",
  "eventId": "evt_01JFK89QXZ4M2N7P"
}
```

**202 Accepted — Duplicate webhook filtered idempotently (not re-enqueued)**

```json
{
  "status": "duplicate",
  "eventId": "evt_01JFK89QXZ4M2N7P"
}
```

**400 Bad Request — Payload failed Zod schema validation (rejected before touching DynamoDB or SQS).**

## Downstream SQS Contract (`schemaVersion: "1.0"`)

Produced by Incident.toQueueMessage(traceId) and consumed by services/triage-worker:

```json
{
  "schemaVersion": "1.0",
  "incidentId": "550e8400-e29b-41d4-a716-446655440000",
  "eventId": "evt_01JFK89QXZ4M2N7P",
  "traceId": "1-676b2f1a-0a1b2c3d4e5f6a7b8c9d0e1f",
  "source": "cloudwatch",
  "serviceName": "payments-api",
  "severity": "P1",
  "title": "High 5xx error rate detected on /v1/charges",
  "description": "Error rate exceeded 15% over 5 consecutive minutes.",
  "environment": "production",
  "metadata": { "region": "us-east-1" },
  "occurredAt": "2026-12-25T21:30:00.000Z"
}
```

## Observability (`AwsObservabilityAdapter`)

Built on Powertools for AWS Lambda (@aws-lambda-powertools/logger, metrics, tracer):

- **CloudWatch Logs (JSON):** Every log line automatically includes traceId, serviceName, and execution context.
- **CloudWatch Metrics (EMF):** Flushed once per request inside `finally { this.observability.flush() }`.
- **IncidentsAccepted** (Count)
- **DuplicateEventsFiltered** (Count)
- **EnqueueLatencyMs** (Milliseconds)
- **AWS X-Ray:** Subsegments wrap idempotency.tryAcquire and sqs.enqueueIncident, annotated with eventId, incidentId, serviceName, and severity.

### CloudWatch Logs Insights Query

```sql
fields @timestamp, level, message, traceId, eventId, incidentId, serviceName, severity
| filter serviceName = "payments-api"
| sort @timestamp desc
| limit 50
```

## Environment Variables

| Variable | Default / Example | Used by |
|---|---|---|
| SERVICE_NAME | sentinel-api | AwsObservabilityAdapter |
| METRICS_NAMESPACE | SentinelAI | AwsObservabilityAdapter |
| IDEMPOTENCY_TABLE_NAME | sentinel-idempotency | DynamoIdempotencyAdapter (pending) |
| INCIDENTS_QUEUE_URL | https://sqs.us-east-1.amazonaws.com/... | SqsIncidentQueueAdapter (pending) |
| PORT | 3000 | main.ts (local dev) |

## Current Status

| Component | Status |
|---|---|
| Domain layer (Incident, errors, ports) | Done |
| AwsObservabilityAdapter (Powertools) | Done |
| Zod DTO (IngestIncidentSchema) | Done |
| IngestIncidentUseCase + Vitest unit tests (3 passing) | Done |
| DynamoIdempotencyAdapter (AWS SDK v3) | Pending |
| SqsIncidentQueueAdapter (AWS SDK v3) | Pending |
| IncidentsController (POST /v1/incidents) + DI wiring in AppModule | Pending |

## Commands

```bash
cd services/api
pnpm test          # Run Vitest unit tests
pnpm run lint      # Run Oxlint (--type-aware)
pnpm run build     # Compile TypeScript (NestJS)
pnpm run start:dev # Run locally in watch mode
```