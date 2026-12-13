import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { allocatePayment, validateAllocations, type OutstandingInvoice } from "./allocation.js";
import { Decimal } from "./money.js";

const inv = (voucherId: string, outstanding: string, dueDate: string, postingDate = "2026-03-01"):
  OutstandingInvoice => ({
    voucherType: "Sales Invoice", voucherId, outstanding, dueDate, postingDate,
  });

describe("M5-T02 phân bổ tự động §4.8", () => {
  it("T-PAY-1: A 100 due ngày 5, B 200 due ngày 10, thu 250 → A hết, B còn 50", () => {
    const r = allocatePayment("250", [
      inv("B", "200", "2026-03-10"),
      inv("A", "100", "2026-03-05"),
    ]);
    expect(r.allocations).toEqual([
      { voucherType: "Sales Invoice", voucherId: "A", allocated: "100", remainingOutstanding: "0" },
      { voucherType: "Sales Invoice", voucherId: "B", allocated: "150", remainingOutstanding: "50" },
    ]);
    expect(r.totalAllocated).toBe("250");
    expect(r.unallocated).toBe("0");
  });

  it("thu dư → phần dư là unallocated (tạm ứng)", () => {
    const r = allocatePayment("400", [inv("A", "100", "2026-03-05"), inv("B", "200", "2026-03-10")]);
    expect(r.totalAllocated).toBe("300");
    expect(r.unallocated).toBe("100");
  });

  it("cùng due_date thì posting_date sớm trước; bỏ qua outstanding ≤ 0", () => {
    const r = allocatePayment("50", [
      inv("C", "0", "2026-03-01"),
      inv("B", "100", "2026-03-05", "2026-03-02"),
      inv("A", "100", "2026-03-05", "2026-03-01"),
    ]);
    expect(r.allocations).toEqual([
      { voucherType: "Sales Invoice", voucherId: "A", allocated: "50", remainingOutstanding: "50" },
    ]);
  });

  it("validateAllocations chặn vượt outstanding và vượt tổng tiền", () => {
    expect(() => validateAllocations("250", [
      { voucherId: "A", allocated: "150", outstanding: "100" },
    ])).toThrow(/vượt số còn phải thu\/trả/);
    expect(() => validateAllocations("100", [
      { voucherId: "A", allocated: "60", outstanding: "100" },
      { voucherId: "B", allocated: "60", outstanding: "100" },
    ])).toThrow(/vượt số tiền thanh toán/);
    expect(validateAllocations("250", [
      { voucherId: "A", allocated: "100", outstanding: "100" },
      { voucherId: "B", allocated: "150", outstanding: "200" },
    ])).toEqual({ totalAllocated: "250", unallocated: "0" });
  });

  it("property 1000 mẫu: Σphân bổ ≤ tiền thu, không vượt outstanding, bảo toàn tổng", () => {
    const cents = fc.integer({ min: 0, max: 1_000_000 });
    fc.assert(fc.property(
      cents,
      fc.array(fc.record({
        outstandingCents: cents,
        dueDay: fc.integer({ min: 1, max: 28 }),
        postingDay: fc.integer({ min: 1, max: 28 }),
      }), { maxLength: 12 }),
      (amountCents, rows) => {
        const amount = new Decimal(amountCents).div(100);
        const invoices = rows.map((row, i) => inv(
          `INV-${i}`, new Decimal(row.outstandingCents).div(100).toString(),
          `2026-03-${String(row.dueDay).padStart(2, "0")}`,
          `2026-02-${String(row.postingDay).padStart(2, "0")}`));
        const r = allocatePayment(amount.toString(), invoices);
        const byId = new Map(invoices.map((x) => [x.voucherId, new Decimal(x.outstanding)]));
        let sum = new Decimal(0);
        for (const line of r.allocations) {
          const allocated = new Decimal(line.allocated);
          expect(allocated.gt(0)).toBe(true);
          expect(allocated.lte(byId.get(line.voucherId) ?? new Decimal(0))).toBe(true);
          expect(new Decimal(line.remainingOutstanding)
            .equals((byId.get(line.voucherId) ?? new Decimal(0)).minus(allocated))).toBe(true);
          sum = sum.plus(allocated);
        }
        expect(sum.lte(amount)).toBe(true);
        expect(sum.equals(r.totalAllocated)).toBe(true);
        expect(sum.plus(r.unallocated).equals(amount)).toBe(true);
        // Thứ tự phân bổ tăng dần theo due_date rồi posting_date
        const order = new Map(invoices.map((x) => [x.voucherId, `${x.dueDate}|${x.postingDate}`]));
        const keys = r.allocations.map((l) => order.get(l.voucherId) ?? "");
        expect(keys).toEqual([...keys].sort());
      },
    ), { numRuns: 1000, seed: 42 });
  });
});
