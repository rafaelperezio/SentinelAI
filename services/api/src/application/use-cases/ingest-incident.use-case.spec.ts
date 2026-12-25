import { describe, expect, it, vi } from 'vitest';
import type { IdempotencyPort } from '../../domain/ports/idempotency.port.js';
import type { IncidentQueuePort } from '../../domain/ports/incident-queue.port.js';
import type { ObservabilityPort } from '../../domain/ports/observability.port.js';
import { IngestIncidentUseCase } from './ingest-incident.use-case.js';
import type { IngestIncidentDto } from '../dtos/ingest-incident.dto.js';

function createMocks() {
  const idempotency: IdempotencyPort = {
    tryAcquire: vi.fn().mockResolvedValue(true),
  };

  const queue: IncidentQueuePort = {
    enqueue: vi.fn().mockResolvedValue(undefined),
  };

  const observability: ObservabilityPort = {
    getTraceId: vi.fn().mockReturnValue('1-676b2f1a-trace-test'),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    addMetric: vi.fn(),
    annotate: vi.fn(),
    traceAsync: vi.fn((_name, fn) => fn()),
    flush: vi.fn(),
  };

  return { idempotency, queue, observability };
}

const validDto: IngestIncidentDto = {
  eventId: 'evt_01JFK89QXZ4M2N7P',
  source: 'cloudwatch',
  serviceName: 'payments-api',
  severity: 'P1',
  title: 'High 5xx error rate detected on /v1/charges',
  description: 'Error rate exceeded 15% over 5 consecutive minutes.',
  timestamp: '2026-12-25T21:30:00Z',
  environment: 'production',
  metadata: { region: 'us-east-1' },
};

describe('IngestIncidentUseCase', () => {
  it('accepts a new incident, enqueues it with traceId, and emits metrics', async () => {
    const { idempotency, queue, observability } = createMocks();
    const useCase = new IngestIncidentUseCase(idempotency, queue, observability);

    const result = await useCase.execute(validDto);

    expect(result.status).toBe('accepted');
    expect(result.incidentId).toBeDefined();
    expect(result.eventId).toBe(validDto.eventId);

    expect(idempotency.tryAcquire).toHaveBeenCalledWith(validDto.eventId, 86400);
    expect(queue.enqueue).toHaveBeenCalledTimes(1);
    expect(queue.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        schemaVersion: '1.0',
        eventId: validDto.eventId,
        traceId: '1-676b2f1a-trace-test',
        serviceName: 'payments-api',
        severity: 'P1',
      }),
    );

    expect(observability.addMetric).toHaveBeenCalledWith('IncidentsAccepted', 'Count', 1);
    expect(observability.flush).toHaveBeenCalledTimes(1);
  });

  it('filters duplicate incidents without enqueueing to SQS', async () => {
    const { idempotency, queue, observability } = createMocks();
    vi.mocked(idempotency.tryAcquire).mockResolvedValue(false);

    const useCase = new IngestIncidentUseCase(idempotency, queue, observability);
    const result = await useCase.execute(validDto);

    expect(result).toEqual({
      status: 'duplicate',
      eventId: validDto.eventId,
    });
    expect(queue.enqueue).not.toHaveBeenCalled();
    expect(observability.addMetric).toHaveBeenCalledWith(
      'DuplicateEventsFiltered',
      'Count',
      1,
    );
    expect(observability.flush).toHaveBeenCalledTimes(1);
  });

  it('logs the error, flushes metrics, and rethrows when SQS enqueue fails', async () => {
    const { idempotency, queue, observability } = createMocks();
    vi.mocked(queue.enqueue).mockRejectedValue(new Error('SQS unavailable'));

    const useCase = new IngestIncidentUseCase(idempotency, queue, observability);

    await expect(useCase.execute(validDto)).rejects.toThrow('SQS unavailable');
    expect(observability.error).toHaveBeenCalledWith(
      'Failed to ingest incident',
      expect.objectContaining({
        eventId: validDto.eventId,
        error: 'SQS unavailable',
      }),
    );
    expect(observability.flush).toHaveBeenCalledTimes(1);
  });
});