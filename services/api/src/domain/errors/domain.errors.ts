export abstract class DomainError extends Error {
  public readonly code: string;

  protected constructor(message: string, code: string) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class InvalidIncidentError extends DomainError {
  constructor(message: string) {
    super(message, 'INVALID_INCIDENT');
  }
}

export class DuplicateIncidentError extends DomainError {
  constructor(eventId: string) {
    super(`Incident with eventId "${eventId}" has already been processed.`, 'DUPLICATE_INCIDENT');
  }
}