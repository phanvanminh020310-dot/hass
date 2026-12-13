import { Decimal } from "@hass/core";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate, listAccounts } from "./accounts.js";
import { createItem } from "./items.js";
import { migrate } from "./migrate.js";
import { getBin, listStockLedger } from "./stock.js";
import { postStockWithRepost } from "./stock-repost.js";
import {
  stockAgeingReport, stockBalanceReport, stockLedgerReport,
} from "./stock-reports.js";
import { withTenant } from "./tenant.js";
import { createWarehouse } from "./warehouse.js";
import "./period.js";

describe("M6-T10 Báo cáo Stock Balance/Ledger/Ageing khớp SLE", () => {
  let db: TestDatabase; let tenantId = ""; let companyId = "";
  let warehouseId = ""; let itemId = ""; let fifoId = "";
  const accounts: Record<string, string> = {};

  beforeAll(async () => {
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('T') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const comp = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Công ty A','CTA') RETURNING id",
        [tenantId]);
      companyId = comp.rows[0]?.id ?? "";
      await applyChartTemplate(c, tenantId, companyId);
      for (const a of await listAccounts(c, tenantId, companyId)) {
        accounts[a.accountNumber] = a.id;
      }
      const root = await createWarehouse(c, tenantId, {
        companyId, name: "Tất cả kho", code: "ALL", isGroup: true });
      warehouseId = (await createWarehouse(c, tenantId, {
        companyId, name: "Kho chính", code: "KHO-CHINH", parentId: root.id })).id;
      itemId = (await createItem(c, tenantId, {
        itemCode: "SP-001", name: "Sản phẩm 1" })).id;
      fifoId = (await createItem(c, tenantId, {
        itemCode: "SP-FIFO", name: "Hàng FIFO", valuationMethod: "FIFO" })).id;
      const move = (item: string, date: string, qty: string, rate?: string) =>
        postStockWithRepost(c, tenantId, {
          companyId, itemId: item, warehouseId, actualQty: qty,
          ...(rate ? { incomingRate: rate } : {}),
          postingDatetime: `${date}T08:00:00+07:00`, postingDate: date,
          voucherType: "Stock Entry", voucherId: `SE-${date}-${qty}`,
          counterAccountId: accounts[qty.startsWith("-") ? "6320" : "3311"] ?? "",
          stockAccountId: accounts["1560"] ?? "",
        });
      // MA: nhập cũ 10@100 (2025-11-01), nhập 10@120, xuất 5 → 15/1650 rate110
      await move(itemId, "2025-11-01", "10", "100");
      await move(itemId, "2026-03-01", "10", "120");
      await move(itemId, "2026-03-02", "-5");
      // FIFO: 10@100 cũ, 10@120 mới, xuất 15 → còn 5@120
      await move(fifoId, "2025-11-01", "10", "100");
      await move(fifoId, "2026-03-01", "10", "120");
      await move(fifoId, "2026-03-02", "-15");
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("Stock Balance khớp bin và Σ stock_value_difference của SLE", async () => {
    const report = await withTenant(db.pool, tenantId, (c) =>
      stockBalanceReport(c, tenantId, { companyId }));
    const ma = report.rows.find((r) => r.itemCode === "SP-001");
    const fifo = report.rows.find((r) => r.itemCode === "SP-FIFO");
    expect(ma).toMatchObject({ qty: "15", stockValue: "1650", valuationRate: "110" });
    expect(fifo).toMatchObject({ qty: "5", stockValue: "600", valuationRate: "120" });
    expect(report.totals).toEqual({ qty: "20", stockValue: "2250" });
    for (const [id, row] of [[itemId, ma], [fifoId, fifo]] as const) {
      const bin = await withTenant(db.pool, tenantId, (c) =>
        getBin(c, tenantId, id, warehouseId));
      expect(row?.stockValue).toBe(bin?.stockValue);
      const ledger = await withTenant(db.pool, tenantId, (c) =>
        listStockLedger(c, tenantId, { itemId: id, warehouseId }));
      const sumDiff = ledger.reduce(
        (s, e) => s.plus(e.stockValueDifference), new Decimal(0));
      expect(sumDiff.toString()).toBe(row?.stockValue);
    }
    // Tại ngày 2026-03-01 (trước xuất): MA 20/2200
    const asOf = await withTenant(db.pool, tenantId, (c) =>
      stockBalanceReport(c, tenantId, { companyId, asOfDate: "2026-03-01" }));
    expect(asOf.rows.find((r) => r.itemCode === "SP-001"))
      .toMatchObject({ qty: "20", stockValue: "2200" });
  });

  it("Stock Ledger: dòng hiệu lực, giá vốn xuất 550/1600, lọc theo item", async () => {
    const report = await withTenant(db.pool, tenantId, (c) =>
      stockLedgerReport(c, tenantId, { companyId, itemId }));
    expect(report.rows.map((r) => [r.actualQty, r.cost, r.stockValue])).toEqual([
      ["10", "0", "1000"], ["10", "0", "2200"], ["-5", "550", "1650"]]);
    expect(report.rows[0]?.itemCode).toBe("SP-001");
    expect(report.rows[0]?.warehouseCode).toBe("KHO-CHINH");
  });

  it("Stock Ageing tại 2026-03-15: bucket theo tuổi layer còn tồn", async () => {
    const report = await withTenant(db.pool, tenantId, (c) =>
      stockAgeingReport(c, tenantId, { companyId, asOfDate: "2026-03-15" }));
    const ma = report.rows.find((r) => r.itemCode === "SP-001");
    const fifo = report.rows.find((r) => r.itemCode === "SP-FIFO");
    // MA suy luận FIFO: còn 5 của lô 2025-11-01 (90+, 5×100) + 10 lô 2026-03-01 (0-30, 10×120)
    expect(ma?.buckets["90+"]).toEqual({ qty: "5", value: "500" });
    expect(ma?.buckets["0-30"]).toEqual({ qty: "10", value: "1200" });
    // FIFO còn 5@120 lô mới
    expect(fifo?.buckets["0-30"]).toEqual({ qty: "5", value: "600" });
    expect(fifo?.buckets["90+"]).toEqual({ qty: "0", value: "0" });
    expect(report.totals["0-30"]).toEqual({ qty: "15", value: "1800" });
    expect(report.totals["90+"]).toEqual({ qty: "5", value: "500" });
  });
});
