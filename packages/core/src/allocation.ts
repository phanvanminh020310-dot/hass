import { KernelError } from "./errors.js";
import { Decimal } from "./money.js";

/**
 * Thuật toán phân bổ thanh toán thuần (§4.8): sắp hóa đơn theo due_date tăng dần
 * (rồi posting_date, rồi mã chứng từ để deterministic), lần lượt trừ.
 * Tiền dùng Decimal (P3); hàm không import DB/HTTP/React.
 */
export interface OutstandingInvoice {
  voucherType: string; voucherId: string;
  outstanding: string; dueDate: string; postingDate: string;
}
export interface AllocationLine {
  voucherType: string; voucherId: string;
  allocated: string; remainingOutstanding: string;
}
export interface AllocationResult {
  allocations: AllocationLine[]; totalAllocated: string; unallocated: string;
}

function parseAmount(value: string, label: string): Decimal {
  let amount: Decimal;
  try {
    amount = new Decimal(value);
  } catch {
    throw new KernelError("VALIDATION", `${label} không phải số hợp lệ: ${value}`);
  }
  if (!amount.isFinite() || amount.lt(0)) {
    throw new KernelError("VALIDATION", `${label} phải là số không âm: ${value}`);
  }
  return amount;
}

export function allocatePayment(amount: string, invoices: OutstandingInvoice[]): AllocationResult {
  const total = parseAmount(amount, "Số tiền thanh toán");
  const sorted = [...invoices]
    .filter((inv) => parseAmount(inv.outstanding, "Số còn phải thu/trả").gt(0))
    .sort((a, b) =>
      a.dueDate.localeCompare(b.dueDate)
      || a.postingDate.localeCompare(b.postingDate)
      || a.voucherType.localeCompare(b.voucherType)
      || a.voucherId.localeCompare(b.voucherId));
  let remaining = total;
  const allocations: AllocationLine[] = [];
  for (const inv of sorted) {
    if (remaining.isZero()) break;
    const outstanding = new Decimal(inv.outstanding);
    const allocated = Decimal.min(remaining, outstanding);
    allocations.push({
      voucherType: inv.voucherType, voucherId: inv.voucherId,
      allocated: allocated.toString(),
      remainingOutstanding: outstanding.minus(allocated).toString(),
    });
    remaining = remaining.minus(allocated);
  }
  return {
    allocations,
    totalAllocated: total.minus(remaining).toString(),
    unallocated: remaining.toString(),
  };
}

/** Kiểm tra phân bổ tay: từng dòng ≤ outstanding, tổng ≤ số tiền thanh toán. */
export function validateAllocations(
  amount: string,
  lines: { voucherId: string; allocated: string; outstanding: string }[],
): { totalAllocated: string; unallocated: string } {
  const total = parseAmount(amount, "Số tiền thanh toán");
  let sum = new Decimal(0);
  const seen = new Set<string>();
  for (const line of lines) {
    if (seen.has(line.voucherId)) {
      throw new KernelError("VALIDATION",
        `Hóa đơn ${line.voucherId} bị phân bổ trùng dòng`, { references: line.voucherId });
    }
    seen.add(line.voucherId);
    const allocated = parseAmount(line.allocated, "Số tiền phân bổ");
    const outstanding = parseAmount(line.outstanding, "Số còn phải thu/trả");
    if (allocated.gt(outstanding)) {
      throw new KernelError("VALIDATION",
        `Phân bổ ${allocated.toString()} cho ${line.voucherId} vượt số còn phải thu/trả ${outstanding.toString()}`,
        { references: line.voucherId });
    }
    sum = sum.plus(allocated);
  }
  if (sum.gt(total)) {
    throw new KernelError("VALIDATION",
      `Tổng phân bổ ${sum.toString()} vượt số tiền thanh toán ${total.toString()}`,
      { paid_amount: "Tổng phân bổ vượt số tiền thanh toán" });
  }
  return { totalAllocated: sum.toString(), unallocated: total.minus(sum).toString() };
}
