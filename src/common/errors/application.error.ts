export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'BUSINESS_RULE_VIOLATION'
  | 'ACCOUNT_NOT_ENTITLED'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'RATE_LIMITED'
  | 'INFRASTRUCTURE_ERROR';

export class ApplicationError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly statusCode: number,
    public readonly details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

/**
 * Rejects a malformed request at the edge, keeping the field-level reasons.
 *
 * The reasons travel as a typed application error rather than as a framework
 * exception so the filter emits them under `details`; without this the caller
 * only ever learns that "something" in the payload was invalid.
 */
export class RequestValidationError extends ApplicationError {
  constructor(details: Readonly<Record<string, unknown>>) {
    super('VALIDATION_ERROR', 'Invalid request', 400, details);
  }
}

export class NotFoundError extends ApplicationError {
  constructor(entity: string, identifier: string) {
    super('NOT_FOUND', `${entity} not found`, 404, { identifier });
  }
}

export class ConflictError extends ApplicationError {
  constructor(message: string, details?: Readonly<Record<string, unknown>>) {
    super('CONFLICT', message, 409, details);
  }
}

export class BusinessRuleError extends ApplicationError {
  constructor(message: string, details?: Readonly<Record<string, unknown>>) {
    super('BUSINESS_RULE_VIOLATION', message, 422, details);
  }
}

/**
 * The account has no right to the service right now (pending, suspended,
 * cancelled or lapsed past its grace). It has its own stable `code` so a caller
 * can tell it from any other business rule without reading `details`;
 * `details.reason` carries the same value and stays for callers that read it.
 */
export class AccountNotEntitledError extends ApplicationError {
  constructor(message: string) {
    super('ACCOUNT_NOT_ENTITLED', message, 422, { reason: 'ACCOUNT_NOT_ENTITLED' });
  }
}

/** A limit of the core itself was reached (not the edge's rate limiter): answered 429. */
export class TooManyRequestsError extends ApplicationError {
  constructor(message: string, details?: Readonly<Record<string, unknown>>) {
    super('RATE_LIMITED', message, 429, details);
  }
}

export class InfrastructureError extends ApplicationError {
  constructor(message: string, details?: Readonly<Record<string, unknown>>) {
    super('INFRASTRUCTURE_ERROR', message, 503, details);
  }
}
