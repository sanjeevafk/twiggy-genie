export const ERROR_CODES = [
  'ALLERGEN_BLOCKED',
  'DIET_BLOCKED',
  'BUDGET_EXCEEDED',
  'CONFIRMATION_REQUIRED',
  'CONFIRMATION_INVALID',
  'CONFIRMATION_EXPIRED',
  'RESTAURANT_CLOSED',
  'ITEM_UNAVAILABLE',
  'NOT_FOUND',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

const HTTP_STATUS: Record<ErrorCode, number> = {
  ALLERGEN_BLOCKED: 409,
  DIET_BLOCKED: 409,
  BUDGET_EXCEEDED: 409,
  CONFIRMATION_REQUIRED: 409,
  CONFIRMATION_INVALID: 409,
  CONFIRMATION_EXPIRED: 410,
  RESTAURANT_CLOSED: 409,
  ITEM_UNAVAILABLE: 409,
  NOT_FOUND: 404,
};

/** Every expected failure in the commerce layer is an AppError with one of the 9 contract codes. */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly details?: Record<string, unknown>;
  readonly httpStatus: number;

  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.details = details;
    this.httpStatus = HTTP_STATUS[code];
  }
}

export function fail(code: ErrorCode, message: string, details?: Record<string, unknown>): never {
  throw new AppError(code, message, details);
}

export type ErrorPayload = {
  error: { code: ErrorCode; message: string; details?: Record<string, unknown> };
  /** Duplicated at top level so simple clients can read `body.code` or `body.error.code`. */
  code: ErrorCode;
  message: string;
};

export function errorPayload(err: AppError): ErrorPayload {
  return {
    error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) },
    code: err.code,
    message: err.message,
  };
}

/** Anything that is not an AppError is a bug; callers turn it into a 500 (never a user-facing 500). */
export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}
