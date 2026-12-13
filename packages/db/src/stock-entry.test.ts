import { stockEntryDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate, listAccounts } from "./accounts.js";
import { syncChildren } from "./child.js";
import { listGLEntries } from "./gl.js";
import { createItem } from "./items.js";
import {
  cancelDocument, createDocument, getDocument, submitDocument,
} from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { getBin, listStockLedger } from "./stock.js";
import { registerStockEntryHooks } from "./stock-entry.js";
import { withTenant } from "./tenant.js";
import { createWarehouse } from "./warehouse.js";
import "./period.js";

describe("M6-T05 Stock Entry receipt/issue/transfer/manufacture + GL", () => {
  let db: TestDatabase; let tenantId = ""; let userId = ""; let companyId = "";
  const warehouses: Record<string, string> = {};
  const items: Record<string, string> = {};
  const accounts: Record<string, string> = {};

  beforeAll(async () => {
    registerStockEntryHooks();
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
      const u = await c.query<{ id: string }>(
        "INSERT INTO app_user (tenant_id,email,display_name,role) VALUES ($1,'kho@x.local','Thủ kho','Stock User') RETURNING id",
        [tenantId]);
      userId = u.rows[0]?.id ?? "";
      const root = await createWarehouse(c, tenantId, {
        companyId, name: "Tất cả kho", code: "ALL", isGroup: true });
      warehouses["KHO-A"] = (await createWarehouse(c, tenantId, {
        companyId, name: "Kho A", code: "KHO-A", parentId: root.id })).id;
      warehouses["KHO-B"] = (await createWarehouse(c, tenantId, {
        companyId, name: "Kho B", code: "KHO-B", parentId: root.id })).id;
      items["SP-001"] = (await createItem(c, tenantId, {
        itemCode: "SP-001", name: "Sản phẩm 1" })).id;
      items["NVL-001"] = (await createItem(c, tenantId, {
        itemCode: "NVL-001", name: "Nguyên liệu" })).id;
      items["TP-001"] = (await createItem(c, tenantId, {
        itemCode: "TP-001", name: "Thành phẩm" })).id;
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  async function entry(type: string, date: string,
    lines: Record<string, unknown>[], extra: Record<string, unknown> = {}) {
    const doc = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, stockEntryDef, {
        company: "Công ty A", stock_entry_type: type, posting_date: date, ...extra,
      }, userId);
      await syncChildren(c, tenantId, created.id, "items",
        lines.map((data) => ({ data })));
      return created;
    });
    await withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, stockEntryDef, doc.id));
    return withTenant(db.pool, tenantId, (c) => getDocument(c, tenantId, doc.id));
  }
  const bin = (item: string, wh: string) => withTenant(db.pool, tenantId, (c) =>
    getBin(c, tenantId, items[item] ?? "", warehouses[wh] ?? ""));
  const glOf = (name: string) => withTenant(db.pool, tenantId, (c) =>
    listGLEntries(c, tenantId, { voucherType: "Stock Entry", voucherId: name }));

  it("receipt 10@100 + 10@120, issue 5 cost 550, GL cân Dr Stock/Cr điều chỉnh rồi ngược", async () => {
    const r1 = await entry("Material Receipt", "2026-03-01",
      [{ item_code: "SP-001", qty: "10", basic_rate: "100", target_warehouse: "KHO-A" }]);
    await entry("Material Receipt", "2026-03-02",
      [{ item_code: "SP-001", qty: "10", basic_rate: "120", target_warehouse: "KHO-A" }]);
    expect(await bin("SP-001", "KHO-A")).toMatchObject({
      actualQty: "20", stockValue: "2200", valuationRate: "110" });
    const gl1 = await glOf(r1.name);
    expect(gl1).toHaveLength(2);
    expect(gl1.find((e) => e.accountId === accounts["1560"])?.debit).toBe("1000.0000");
    expect(gl1.find((e) => e.accountId === accounts["6422"])?.credit).toBe("1000.0000");

    const issue = await entry("Material Issue", "2026-03-03",
      [{ item_code: "SP-001", qty: "5", source_warehouse: "KHO-A" }]);
    expect(issue.data["total_amount"]).toBe("550");
    expect(await bin("SP-001", "KHO-A")).toMatchObject({
      actualQty: "15", stockValue: "1650" });
    const glIssue = await glOf(issue.name);
    expect(glIssue.find((e) => e.accountId === accounts["6422"])?.debit).toBe("550.0000");
    expect(glIssue.find((e) => e.accountId === accounts["1560"])?.credit).toBe("550.0000");
  });

  it("transfer 5 A→B giữ tổng giá trị 1650, GL ròng 0, giá chuyển 110", async () => {
    const tr = await entry("Material Transfer", "2026-03-04",
      [{ item_code: "SP-001", qty: "5",
         source_warehouse: "KHO-A", target_warehouse: "KHO-B" }]);
    expect(await bin("SP-001", "KHO-A")).toMatchObject({
      actualQty: "10", stockValue: "1100" });
    expect(await bin("SP-001", "KHO-B")).toMatchObject({
      actualQty: "5", stockValue: "550", valuationRate: "110" });
    const gl = await glOf(tr.name);
    const net = gl.reduce((s, e) => s + Number(e.debit) - Number(e.credit), 0);
    expect(net).toBe(0);
    const ledger = await withTenant(db.pool, tenantId, (c) =>
      listStockLedger(c, tenantId, { voucherType: "Stock Entry", voucherId: tr.name }));
    expect(ledger.map((e) => e.stockValueDifference).sort()).toEqual(["-550", "550"]);
  });

  it("manufacture: tiêu hao 10 NVL@50 → 2 TP giá vốn 250/cái, GL ròng 0", async () => {
    await entry("Material Receipt", "2026-03-05",
      [{ item_code: "NVL-001", qty: "20", basic_rate: "50", target_warehouse: "KHO-A" }]);
    const mfg = await entry("Manufacture", "2026-03-06", [
      { item_code: "NVL-001", qty: "10", source_warehouse: "KHO-A" },
      { item_code: "TP-001", qty: "2", target_warehouse: "KHO-B",
        is_finished_item: true },
    ]);
    expect(await bin("NVL-001", "KHO-A")).toMatchObject({
      actualQty: "10", stockValue: "500" });
    expect(await bin("TP-001", "KHO-B")).toMatchObject({
      actualQty: "2", stockValue: "500", valuationRate: "250" });
    const gl = await glOf(mfg.name);
    expect(gl.reduce((s, e) => s + Number(e.debit), 0))
      .toBe(gl.reduce((s, e) => s + Number(e.credit), 0));
  });

  it("cancel issue đảo SLE+GL khôi phục tồn; validate thiếu kho/giá bị chặn", async () => {
    const issue = await entry("Material Issue", "2026-03-07",
      [{ item_code: "SP-001", qty: "5", source_warehouse: "KHO-B" }]);
    expect(await bin("SP-001", "KHO-B")).toMatchObject({ actualQty: "0", stockValue: "0" });
    await withTenant(db.pool, tenantId, (c) =>
      cancelDocument(c, tenantId, stockEntryDef, issue.id));
    expect(await bin("SP-001", "KHO-B")).toMatchObject({
      actualQty: "5", stockValue: "550" });
    const gl = await glOf(issue.name);
    expect(gl.reduce((s, e) => s + Number(e.debit) - Number(e.credit), 0)).toBe(0);
    const stockNet = gl.filter((e) => e.accountId === accounts["1560"])
      .reduce((s, e) => s + Number(e.debit) - Number(e.credit), 0);
    expect(stockNet).toBe(0);

    await expect(entry("Material Receipt", "2026-03-08",
      [{ item_code: "SP-001", qty: "1", target_warehouse: "KHO-A" }]))
      .rejects.toMatchObject({ code: "VALIDATION" });
    await expect(entry("Material Transfer", "2026-03-08",
      [{ item_code: "SP-001", qty: "1", source_warehouse: "KHO-A",
         target_warehouse: "KHO-A" }]))
      .rejects.toMatchObject({ code: "VALIDATION" });
  });
});
