import { KernelError } from "./errors.js";
import { Decimal } from "./money.js";

/**
 * Document mapping thuần (§4.10): tiến độ per_delivered/per_billed/
 * per_received/per_ordered, số lượng còn lại và chặn vượt allowance.
 * Mọi số lượng là chuỗi decimal (P3).
 */

/** Phần trăm đã xử lý, làm tròn 2dp ROUND_HALF_UP; vượt allowance hiện >100. */
export function percentProcessed(processedQty: string, sourceQty: string): string {
  const source = new Decimal(sourceQty);
  if (source.lte(0)) return "0";
  return new Decimal(processedQty).times(100).div(source)
    .toDecimalPlaces(2).toString();
}

/** Số lượng còn lại chưa xử lý, không âm. */
export function remainingQty(sourceQty: string, processedQty: string): string {
  const remaining = new Decimal(sourceQty).minus(processedQty);
  return remaining.lt(0) ? "0" : remaining.toString();
}

export interface AllowanceCheck {
  sourceQty: string;
  /** Đã xử lý bởi chứng từ đích đã ghi sổ (không gồm chứng từ đang xét). */
  processedQty: string;
  newQty: string;
  allowancePercent: string;
  label: string;
}

/** Chặn xử lý vượt qty nguồn × (1 + allowance%) (§4.10) → VALIDATION. */
export function assertWithinAllowance(check: AllowanceCheck): void {
  const limit = new Decimal(check.sourceQty)
    .times(new Decimal(1).plus(new Decimal(check.allowancePercent).div(100)));
  const total = new Decimal(check.processedQty).plus(check.newQty);
  if (total.gt(limit)) {
    throw new KernelError(
      "VALIDATION",
      `Số lượng ${check.label} vượt giới hạn: đã xử lý ${check.processedQty} + mới ${check.newQty} > ${limit.toString()} (nguồn ${check.sourceQty}, allowance ${check.allowancePercent}%)`,
      { qty: `Vượt allowance ${check.allowancePercent}%` },
    );
  }
}
