export const IDEMPOTENCY_PORT = Symbol('IDEMPOTENCY_PORT');

export interface IdempotencyPort {
  /**
   * Atomically reserves an eventId with a TTL.
   * Returns `true` if the key was newly reserved (first time seen),
   * or `false` if it already exists (duplicate webhook).
   */
  tryAcquire(eventId: string, ttlSeconds: number): Promise<boolean>;
}