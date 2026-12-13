import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  buildDepreciationSchedule, prorataDepreciation,
} from "./depreciation.js";
import { Decimal } from "./money.js";

describe("M8-T02 depreciation engine §4.9", () => {
  it("T-DEP-1: 12tr, salvage 1.2tr, 36 tháng → 300k/tháng, tổng 10.8tr", () => {
    const rows = buildDepreciationSchedule({
      cost: "12000000", salvage: "1200000", usefulLifeMonths: 36,
      startDate: "2026-01-01", method: "STRAIGHT_LINE", precision: 0,
    });
    expect(rows).toHaveLength(36);
    expect(rows.every((r) => r.amount === "300000")).toBe(true);
    expect(rows[0]?.date).toBe("2026-01-31");
    expect(rows[35]?.accumulatedAfter).toBe("10800000");
    expect(rows[35]?.netBookValueAfter).toBe("1200000");
  });

  it("T-DEP-2: 1000, salvage 0, 3 tháng → 333.33/333.33/333.34", () => {
    const rows = buildDepreciationSchedule({
      cost: "1000.00", salvage: "0", usefulLifeMonths: 3,
      startDate: "2026-01-01", method: "STRAIGHT_LINE", precision: 2,
    });
    expect(rows.map((r) => r.amount)).toEqual(["333.33", "333.33", "333.34"]);
  });

  it("T-DEP-3: declining 10000, 20%/năm → 2000, 1600, 1280", () => {
    const rows = buildDepreciationSchedule({
      cost: "10000", salvage: "0", usefulLifeMonths: 60,
      startDate: "2026-01-01", method: "DECLINING_BALANCE",
      ratePercent: "20", periodMonths: 12, precision: 2,
    });
    expect(rows.slice(0, 3).map((r) => r.amount))
      .toEqual(["2000.00", "1600.00", "1280.00"]);
    const total = rows.reduce((s, r) => s.plus(r.amount), new Decimal(0));
    expect(total.toString()).toBe("10000");
    expect(rows[rows.length - 1]?.netBookValueAfter).toBe("0.00");
  });

  it("prorata theo ngày đến ngày thanh lý", () => {
    // 300000/tháng, 15/31 ngày của tháng 1 → 145161.29 (precision 2)
    expect(prorataDepreciation({
      monthlyAmount: "300000", fromDate: "2026-01-01",
      toDate: "2026-01-15", precision: 2,
    })).toBe("145161.29");
  });

  it("property 1000 mẫu: Σ lịch = cost-salvage, NBV ≥ salvage", () => {
    fc.assert(fc.property(
      fc.integer({ min: 1000, max: 100_000_000 }),
      fc.integer({ min: 0, max: 90 }),
      fc.integer({ min: 1, max: 120 }),
      fc.constantFrom("STRAIGHT_LINE" as const, "DECLINING_BALANCE" as const),
      (cost, salvagePct, life, method) => {
        const salvage = Math.floor(cost * salvagePct / 100);
        const rows = buildDepreciationSchedule({
          cost: String(cost), salvage: String(salvage),
          usefulLifeMonths: life, startDate: "2026-01-15",
          method, ratePercent: "25", precision: 2,
        });
        const total = rows.reduce((s, r) => s.plus(r.amount), new Decimal(0));
        if (!total.equals(new Decimal(cost - salvage))) return false;
        return rows.every((r) =>
          new Decimal(r.netBookValueAfter).gte(salvage)
          && new Decimal(r.amount).gte(0));
      },
    ), { numRuns: 1000, seed: 42 });
  });
});
