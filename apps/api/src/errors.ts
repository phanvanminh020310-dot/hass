export const ERROR_CODES = [
  "VALIDATION",
  "FORBIDDEN",
  "UNAUTHORIZED",
  "NOT_FOUND",
  "CONFLICT",
  "DOCSTATUS_INVALID",
  "PERIOD_CLOSED",
  "INSUFFICIENT_STOCK",
  "UNBALANCED",
  "LINKED_DOCUMENTS",
  "RATE_LIMITED",
  "INTERNAL",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

const HTTP_STATUS: Record<ErrorCode, number> = {
  VALIDATION: 422,
  FORBIDDEN: 403,
  UNAUTHORIZED: 401,
  NOT_FOUND: 404,
  CONFLICT: 409,
  DOCSTATUS_INVALID: 422,
  PERIOD_CLOSED: 422,
  INSUFFICIENT_STOCK: 422,
  UNBALANCED: 422,
  LINKED_DOCUMENTS: 409,
  RATE_LIMITED: 429,
  INTERNAL: 500,
};

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly fields: Record<string, string> | undefined;

  constructor(code: ErrorCode, message: string, fields?: Record<string, string>) {
    super(message);
    this.code = code;
    this.fields = fields;
  }

  get statusCode(): number {
    return HTTP_STATUS[this.code];
  }
}
