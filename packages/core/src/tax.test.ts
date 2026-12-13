import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { Decimal } from "./money.js";
import { calculateTaxes } from "./tax.js";

describe("tax engine §4.6", () => {
  it("T-TAX-1: tổng 289.83 đúng từng xu", () => {
    const r = calculateTaxes({
      items: [
        { qty: "2", rate: "100.00" },
        { qty: "1", rate: "50.50" },
      ],
      taxes: [
        { chargeType: "ON_NET_TOTAL", rate: "10" },
        { chargeType: "ON_PREVIOUS_ROW_TOTAL", rate: "5", rowId: 1 },
        { chargeType: "ON_PREVIOUS_ROW_AMOUNT", rate: "2", rowId: 1 },
      ],
    });
    expect(r.netTotal).toBe("250.5");
    expect(r.taxes.map((t) => t.amount)).toEqual(["25.05", "13.78", "0.5"]);
    expect(r.taxes.map((t) => t.cumulativeTotal)).toEqual(["275.55", "289.33", "289.83"]);
    expect(r.grandTotal).toBe("289.83");
    // Σ phân bổ thuế theo dòng = tổng từng dòng thuế
    for (const tax of r.taxes) {
      const sum = tax.allocations.reduce((a, x) => a.plus(x), new Decimal(0));
      expect(sum.toString()).toBe(tax.amount);
    }
  });

  it("T-TAX-2: inclusive 110 gồm thuế 10% → net 100, tax 10, total 110", () => {
    const r = calculateTaxes({
      items: [{ qty: "1", rate: "110.00" }],
      taxes: [{ chargeType: "ON_NET_TOTAL", rate: "10", includedInPrintRate: true }],
    });
    expect(r.netTotal).toBe("100");
    expect(r.taxes[0]?.amount).toBe("10");
    expect(r.grandTotal).toBe("110");
    expect(r.items[0]?.netAmount).toBe("100");
  });

  it("ACTUAL + Deduct + chiết khấu tổng phân bổ, dòng cuối nhận dư", () => {
    const r = calculateTaxes({
      items: [
        { qty: "1", rate: "100" },
        { qty: "1", rate: "100" },
        { qty: "1", rate: "100" },
      ],
      discountAmount: "10",
      taxes: [
        { chargeType: "ACTUAL", amount: "7" },
        { chargeType: "ON_NET_TOTAL", rate: "10", addDeduct: "Deduct" },
      ],
    });
    expect(r.netTotal).toBe("290");
    expect(r.items.map((i) => i.netAmount)).toEqual(["96.67", "96.67", "96.66"]);
    expect(r.taxes.map((t) => t.amount)).toEqual(["7", "-29"]);
    expect(r.grandTotal).toBe("268");
  });

  it("property: grand_total độc lập thứ tự dòng hàng, phân bổ khớp tổng", () => {
    const itemArb = fc.record({
      qty: fc.integer({ min: 1, max: 20 }).map(String),
      rate: fc.integer({ min: 1, max: 100000 }).map((c) => (c / 100).toFixed(2)),
    });
    fc.assert(
      fc.property(fc.array(itemArb, { minLength: 1, maxLength: 6 }), (items) => {
        const taxes = [
          { chargeType: "ON_NET_TOTAL" as const, rate: "10" },
          { chargeType: "ON_PREVIOUS_ROW_TOTAL" as const, rate: "5", rowId: 1 },
          { chargeType: "ACTUAL" as const, amount: "3.33" },
        ];
        const a = calculateTaxes({ items, taxes });
        const b = calculateTaxes({ items: [...items].reverse(), taxes });
        if (a.grandTotal !== b.grandTotal || a.netTotal !== b.netTotal) return false;
        return a.taxes.every((t) =>
          t.allocations.reduce((s, x) => s.plus(x), new Decimal(0)).toString() === t.amount);
      }),
      { numRuns: 1000 },
    );
  });
});
