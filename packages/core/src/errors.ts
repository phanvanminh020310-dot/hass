/** Mã lỗi nghiệp vụ §3-A10, dùng chung core/db/api. */
export const KERNEL_ERROR_CODES = [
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

export type KernelErrorCode = (typeof KERNEL_ERROR_CODES)[number];

export class KernelError extends Error {
  readonly code: KernelErrorCode;
  readonly fields: Record<string, string> | undefined;

  constructor(code: KernelErrorCode, message: string, fields?: Record<string, string>) {
    super(message);
    this.code = code;
    this.fields = fields;
  }
}
