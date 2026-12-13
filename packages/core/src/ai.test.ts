import { describe, expect, it } from "vitest";
import { explainApiError, parseNaturalFilter } from "./ai.js";

const TODAY = "2026-12-13"; // Chủ nhật

describe("M10-T04 AI Copilot parser deterministic", () => {
  it("hóa đơn bán chưa thanh toán tháng này", () => {
    const parsed = parseNaturalFilter("hóa đơn bán chưa thanh toán tháng này", TODAY);
    expect(parsed.doctype).toBe("Sales Invoice");
    expect(parsed.filters).toContainEqual(
      { field: "outstanding_amount", op: "gt", value: "0" });
    expect(parsed.filters).toContainEqual(
      { field: "posting_date", op: "gte", value: "2026-12-01" });
    expect(parsed.filters).toContainEqual(
      { field: "posting_date", op: "lt", value: "2027-01-01" });
    expect(parsed.explanation).toContain("Hóa đơn bán");
  });

  it("công việc quá hạn ưu tiên cao (không dấu cũng hiểu)", () => {
    const parsed = parseNaturalFilter("cong viec qua han uu tien cao", TODAY);
    expect(parsed.doctype).toBe("Task");
    expect(parsed.filters).toContainEqual(
      { field: "due_date", op: "lt", value: TODAY });
    expect(parsed.filters).toContainEqual(
      { field: "priority", op: "eq", value: "Cao" });
  });

  it("số tiền triệu/tỷ và khách hàng", () => {
    const parsed = parseNaturalFilter(
      "đơn bán của khách Công ty ABC trên 10 triệu", TODAY);
    expect(parsed.doctype).toBe("Sales Order");
    expect(parsed.filters).toContainEqual(
      { field: "grand_total", op: "gt", value: "10000000" });
    expect(parsed.filters).toContainEqual(
      { field: "customer", op: "contains", value: "Công ty ABC" });
    const ty = parseNaturalFilter("hóa đơn mua dưới 1,5 tỷ", TODAY);
    expect(ty.filters).toContainEqual(
      { field: "grand_total", op: "lt", value: "1500000000" });
  });

  it("trạng thái vòng đời và tuần này", () => {
    const parsed = parseNaturalFilter("phiếu kho nháp tuần này", TODAY);
    expect(parsed.doctype).toBe("Stock Entry");
    expect(parsed.filters).toContainEqual(
      { field: "docstatus", op: "eq", value: "0" });
    // Tuần bắt đầu thứ Hai 2026-12-07.
    expect(parsed.filters).toContainEqual(
      { field: "posting_date", op: "gte", value: "2026-12-07" });
  });

  it("không hiểu thì nói rõ, không bịa DocType/filter", () => {
    const parsed = parseNaturalFilter("thời tiết ngày mai thế nào", TODAY);
    expect(parsed.doctype).toBeNull();
    expect(parsed.filters).toEqual([]);
    expect(parsed.explanation).toContain("chưa hiểu");
    expect(parsed.suggestions.length).toBeGreaterThan(0);
  });

  it("giải thích lỗi API theo mã, mã lạ không bịa", () => {
    const known = explainApiError("INSUFFICIENT_STOCK", "Tồn kho không đủ");
    expect(known.title.toLowerCase()).toContain("tồn kho");
    expect(known.suggestion.length).toBeGreaterThan(0);
    const unknown = explainApiError("MA_LA", "Thông điệp gốc từ server");
    expect(unknown.explanation).toContain("Thông điệp gốc từ server");
    expect(unknown.explanation).toContain("chưa có giải thích");
  });
});
