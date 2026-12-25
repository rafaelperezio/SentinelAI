import { randomUUID } from 'node:crypto';
import { InvalidIncidentError } from '../errors/domain.errors.js';

export type IncidentSeverity = 'P1' | 'P2' | 'P3' | 'P4';
export type IncidentStatus = 'PENDING' | 'ANALYZED' | 'FAILED';

export interface IncidentProps {
  id: string;
  eventId: string;
  source: string;
  serviceName: string;
  severity: IncidentSeverity;
  title: string;
  description: string;
  environment: string;
  metadata: Record<string, unknown>;
  occurredAt: Date;
  status: IncidentStatus;
  createdAt: Date;
}

export interface CreateIncidentInput {
  eventId: string;
  source: string;
  serviceName: string;
  severity: IncidentSeverity;
  title: string;
  description: string;
  environment?: string;
  metadata?: Record<string, unknown>;
  occurredAt: Date;
}

export interface IncidentQueueMessage {
  schemaVersion: '1.0';
  incidentId: string;
  eventId: string;
  traceId?: string;
  source: string;
  serviceName: string;
  severity: IncidentSeverity;
  title: string;
  description: string;
  environment: string;
  metadata: Record<string, unknown>;
  occurredAt: string;
}

export class Incident {
  private constructor(private readonly props: IncidentProps) {}

  public static create(input: CreateIncidentInput): Incident {
    if (!input.eventId.trim()) {
      throw new InvalidIncidentError('eventId is required.');
    }
    if (!input.serviceName.trim()) {
      throw new InvalidIncidentError('serviceName is required.');
    }
    if (!input.title.trim()) {
      throw new InvalidIncidentError('title is required.');
    }
    if (Number.isNaN(input.occurredAt.getTime())) {
      throw new InvalidIncidentError('occurredAt must be a valid date.');
    }

    return new Incident({
      id: randomUUID(),
      eventId: input.eventId.trim(),
      source: input.source.trim().toLowerCase(),
      serviceName: input.serviceName.trim().toLowerCase(),
      severity: input.severity,
      title: input.title.trim(),
      description: input.description.trim(),
      environment: (input.environment ?? 'production').trim().toLowerCase(),
      metadata: input.metadata ?? {},
      occurredAt: input.occurredAt,
      status: 'PENDING',
      createdAt: new Date(),
    });
  }

  public get id(): string {
    return this.props.id;
  }

  public get eventId(): string {
    return this.props.eventId;
  }

  public get source(): string {
    return this.props.source;
  }

  public get serviceName(): string {
    return this.props.serviceName;
  }

  public get severity(): IncidentSeverity {
    return this.props.severity;
  }

  public get title(): string {
    return this.props.title;
  }

  public get description(): string {
    return this.props.description;
  }

  public get environment(): string {
    return this.props.environment;
  }

  public get metadata(): Record<string, unknown> {
    return { ...this.props.metadata };
  }

  public get occurredAt(): Date {
    return this.props.occurredAt;
  }

  public get status(): IncidentStatus {
    return this.props.status;
  }

  public get createdAt(): Date {
    return this.props.createdAt;
  }

  /**
   * Serializes the entity into the versioned SQS message contract
   * consumed by the Python triage worker.
   */
  public toQueueMessage(traceId?: string): IncidentQueueMessage {
    return {
      schemaVersion: '1.0',
      incidentId: this.props.id,
      eventId: this.props.eventId,
      ...(traceId ? { traceId } : {}),
      source: this.props.source,
      serviceName: this.props.serviceName,
      severity: this.props.severity,
      title: this.props.title,
      description: this.props.description,
      environment: this.props.environment,
      metadata: this.props.metadata,
      occurredAt: this.props.occurredAt.toISOString(),
    };
  }
}