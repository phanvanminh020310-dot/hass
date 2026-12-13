import { describe, expect, it } from "vitest";
import { evaluatePricing, type PricingRule } from "./pricing.js";

const rules: PricingRule[] = [
  { name: "Giảm nhóm 5%", priority: 2, itemGroup: "Đồ uống", discountPercent: "5" },
  { name: "Giảm SP-001 cho ABC 10%", priority: 1, itemCode: "SP-001", customer: "Công ty ABC", discountPercent: "10" },
  { name: "Giá cố định SP-001", priority: 1, itemCode: "SP-001", rate: "4500" },
  { name: "Mua sỉ từ 100", priority: 0, itemCode: "SP-001", minQty: "100", discountPercent: "20" },
  { name: "Hết hạn", priority: 0, itemCode: "SP-001", validUpto: "2025-12-31", discountPercent: "50" },
];

describe("M4-T08 Pricing Rule deterministic + explain", () => {
  it("ưu tiên nhỏ thắng; cùng priority thì cụ thể hơn thắng; explain rõ", () => {
    const r = evaluatePricing(rules, {
      itemCode: "SP-001", itemGroup: "Đồ uống", customer: "Công ty ABC",
      qty: "10", date: "2026-03-10", baseRate: "5000",
    });
    expect(r.appliedRule).toBe("Giảm SP-001 cho ABC 10%");
    expect(r.rate).toBe("4500");
    expect(r.discountPercent).toBe("10");
    const byName = new Map(r.explanation.map((e) => [e.rule, e]));
    expect(byName.get("Mua sỉ từ 100")?.matched).toBe(false);
    expect(byName.get("Mua sỉ từ 100")?.reason).toContain("số lượng");
    expect(byName.get("Hết hạn")?.matched).toBe(false);
    expect(byName.get("Giá cố định SP-001")?.matched).toBe(true);
    expect(byName.get("Giá cố định SP-001")?.reason).toContain("thua");
  });

  it("deterministic: đảo thứ tự rule đầu vào kết quả không đổi", () => {
    const ctx = { itemCode: "SP-001", itemGroup: "Đồ uống", customer: "Khác",
      qty: "200", date: "2026-03-10", baseRate: "5000" };
    const a = evaluatePricing(rules, ctx);
    const b = evaluatePricing([...rules].reverse(), ctx);
    expect(a.appliedRule).toBe("Mua sỉ từ 100");
    expect(a.rate).toBe("4000");
    expect(b).toEqual(a);
  });

  it("không rule nào khớp → giữ giá gốc", () => {
    const r = evaluatePricing(rules, {
      itemCode: "SP-999", qty: "1", date: "2026-03-10", baseRate: "1234",
    });
    expect(r.appliedRule).toBeNull();
    expect(r.rate).toBe("1234");
  });
});
