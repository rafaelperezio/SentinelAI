import { Incident } from '../../domain/entities/incident.entity.js';
import type { IdempotencyPort } from '../../domain/ports/idempotency.port.js';
import type { IncidentQueuePort } from '../../domain/ports/incident-queue.port.js';
import type { ObservabilityPort } from '../../domain/ports/observability.port.js';
import type { IngestIncidentDto } from '../dtos/ingest-incident.dto.js';

const DEFAULT_IDEMPOTENCY_TTL_SECONDS = 60 * 60 * 24; // 24 hours

export interface IngestIncidentResult {
  status: 'accepted' | 'duplicate';
  incidentId?: string;
  eventId: string;
}

export class IngestIncidentUseCase {
  constructor(
    private readonly idempotency: IdempotencyPort,
    private readonly queue: IncidentQueuePort,
    private readonly observability: ObservabilityPort,
    private readonly ttlSeconds = DEFAULT_IDEMPOTENCY_TTL_SECONDS,
  ) {}

  public async execute(dto: IngestIncidentDto): Promise<IngestIncidentResult> {
    const traceId = this.observability.getTraceId();

    this.observability.annotate('serviceName', dto.serviceName);
    this.observability.annotate('severity', dto.severity);

    try {
      const acquired = await this.observability.traceAsync(
        'idempotency.tryAcquire',
        () => this.idempotency.tryAcquire(dto.eventId, this.ttlSeconds),
        { annotations: { eventId: dto.eventId } },
      );

      if (!acquired) {
        this.observability.addMetric('DuplicateEventsFiltered', 'Count', 1);
        this.observability.info('Duplicate incident webhook filtered', {
          eventId: dto.eventId,
          serviceName: dto.serviceName,
        });

        return {
          status: 'duplicate',
          eventId: dto.eventId,
        };
      }

      const incident = Incident.create({
        eventId: dto.eventId,
        source: dto.source,
        serviceName: dto.serviceName,
        severity: dto.severity,
        title: dto.title,
        description: dto.description,
        environment: dto.environment,
        metadata: dto.metadata,
        occurredAt: new Date(dto.timestamp),
      });

      const message = incident.toQueueMessage(traceId);

      await this.observability.traceAsync(
        'sqs.enqueueIncident',
        () => this.queue.enqueue(message),
        {
          metricName: 'EnqueueLatencyMs',
          annotations: {
            incidentId: incident.id,
            serviceName: incident.serviceName,
            severity: incident.severity,
          },
        },
      );

      this.observability.addMetric('IncidentsAccepted', 'Count', 1);
      this.observability.info('Incident accepted and enqueued', {
        incidentId: incident.id,
        eventId: incident.eventId,
        serviceName: incident.serviceName,
        severity: incident.severity,
      });

      return {
        status: 'accepted',
        incidentId: incident.id,
        eventId: incident.eventId,
      };
    } catch (error) {
      this.observability.error('Failed to ingest incident', {
        eventId: dto.eventId,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    } finally {
      this.observability.flush();
    }
  }
}