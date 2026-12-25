import type { IncidentQueueMessage } from '../entities/incident.entity.js';

export const INCIDENT_QUEUE_PORT = Symbol('INCIDENT_QUEUE_PORT');

export interface IncidentQueuePort {
  /**
   * Publishes a versioned incident message to the asynchronous triage queue.
   */
  enqueue(message: IncidentQueueMessage): Promise<void>;
}