import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  assertWithinAllowance, percentProcessed, remainingQty,
} from "./mapping.js";
import { Decimal } from "./money.js";

describe("M7-T01 mapping core (§4.10)", () => {
  it("per_delivered/per_billed: 40/100 = 40%, đủ = 100%, vượt allowance hiện >100", () => {
    expect(percentProcessed("40", "100")).toBe("40");
    expect(percentProcessed("100", "100")).toBe("100");
    expect(percentProcessed("110", "100")).toBe("110");
    expect(percentProcessed("1", "3")).toBe("33.33");
    expect(percentProcessed("0", "0")).toBe("0");
  });

  it("remainingQty = nguồn - đã xử lý, không âm", () => {
    expect(remainingQty("100", "40")).toBe("60");
    expect(remainingQty("100", "110")).toBe("0");
  });

  it("allowance: vượt bị chặn VALIDATION, trong allowance qua", () => {
    expect(() => assertWithinAllowance({
      sourceQty: "100", processedQty: "90", newQty: "11", allowancePercent: "0",
      label: "giao hàng",
    })).toThrowError(/vượt/);
    expect(() => assertWithinAllowance({
      sourceQty: "100", processedQty: "90", newQty: "20", allowancePercent: "10",
      label: "giao hàng",
    })).not.toThrow();
    expect(() => assertWithinAllowance({
      sourceQty: "100", processedQty: "90", newQty: "21", allowancePercent: "10",
      label: "giao hàng",
    })).toThrowError(/vượt/);
  });

  it("property 1000 mẫu: percent đơn điệu theo processed; remaining+processed>=nguồn", () => {
    fc.assert(fc.property(
      fc.integer({ min: 1, max: 100000 }),
      fc.integer({ min: 0, max: 200000 }),
      fc.integer({ min: 0, max: 200000 }),
      (source, a, b) => {
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        const pLo = new Decimal(percentProcessed(String(lo), String(source)));
        const pHi = new Decimal(percentProcessed(String(hi), String(source)));
        if (pHi.lt(pLo)) return false;
        const rem = new Decimal(remainingQty(String(source), String(hi)));
        return rem.gte(0) && rem.plus(hi).gte(source);
      },
    ), { numRuns: 1000, seed: 42 });
  });
});
