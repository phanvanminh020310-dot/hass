import { describe, expect, it } from "vitest";
import { formatDateTimeVN, formatDateVN, formatMoneyVN, formatNumberVN } from "./format.js";

describe("M10-T06 định dạng vi-VN", () => {
  it("tiền VND nhóm nghìn dấu chấm, không lẻ, giữ chính xác số lớn", () => {
    expect(formatMoneyVN("1234567890")).toBe("1.234.567.890 ₫");
    expect(formatMoneyVN("1234567.89")).toBe("1.234.568 ₫"); // ROUND_HALF_UP 0 lẻ
    expect(formatMoneyVN("-50000")).toBe("-50.000 ₫");
    expect(formatMoneyVN("0")).toBe("0 ₫");
    // Số vượt float an toàn vẫn đúng từng chữ số (Decimal string).
    expect(formatMoneyVN("9007199254740993")).toBe("9.007.199.254.740.993 ₫");
  });

  it("tiền ngoại tệ 2 lẻ, thập phân dấu phẩy", () => {
    expect(formatMoneyVN("1234.5", "USD")).toBe("1.234,50 USD");
    expect(formatMoneyVN("1234.555", "USD")).toBe("1.234,56 USD");
  });

  it("số lượng vi-VN", () => {
    expect(formatNumberVN("1234567.891", 2)).toBe("1.234.567,89");
    expect(formatNumberVN("10")).toBe("10");
    expect(formatNumberVN("0.5", 3)).toBe("0,500");
  });

  it("ngày dd/MM/yyyy và giờ", () => {
    expect(formatDateVN("2026-12-13")).toBe("13/12/2026");
    expect(formatDateVN(new Date(Date.UTC(2026, 0, 5)))).toBe("05/01/2026");
    expect(formatDateTimeVN("2026-12-13T09:05:00+07:00")).toContain("13/12/2026");
  });
});
