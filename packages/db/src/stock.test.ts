import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createItem } from "./items.js";
import { migrate } from "./migrate.js";
import {
  getBin, listStockLayers, listStockLedger, postStock, reverseStockEntry,
  type StockMovementInput,
} from "./stock.js";
import { withTenant } from "./tenant.js";
import { createWarehouse } from "./warehouse.js";

describe("M6-T03 postStock + advisory lock + chặn tồn âm §4.7", () => {
  let db: TestDatabase;
  let tenantId = ""; let otherTenantId = ""; let companyId = "";
  let warehouseId = ""; let groupWarehouseId = "";
  const items: Record<string, string> = {};
  let seq = 0;

  const move = (item: string, actualQty: string, incomingRate?: string):
    StockMovementInput => ({
    companyId, itemId: items[item] ?? "", warehouseId, actualQty,
    ...(incomingRate ? { incomingRate } : {}),
    postingDatetime: new Date(Date.UTC(2026, 2, 1, seq++)).toISOString(),
    voucherType: "Stock Entry", voucherId: `SE-${seq}`,
  });
  const post = (input: StockMovementInput) =>
    withTenant(db.pool, tenantId, (c) => postStock(c, tenantId, input));
  const bin = (item: string) =>
    withTenant(db.pool, tenantId, (c) => getBin(c, tenantId, items[item] ?? "", warehouseId));

  beforeAll(async () => {
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('T'),('T2') RETURNING id");
    tenantId = t.rows[0]?.id ?? ""; otherTenantId = t.rows[1]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const comp = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Công ty A','CTA') RETURNING id",
        [tenantId]);
      companyId = comp.rows[0]?.id ?? "";
      const root = await createWarehouse(c, tenantId, {
        companyId, name: "Tất cả kho", code: "ALL", isGroup: true });
      groupWarehouseId = root.id;
      warehouseId = (await createWarehouse(c, tenantId, {
        companyId, name: "Kho chính", code: "KHO-CHINH", parentId: root.id })).id;
      items["MA"] = (await createItem(c, tenantId, {
        itemCode: "SP-MA", name: "Hàng bình quân" })).id;
      items["FIFO"] = (await createItem(c, tenantId, {
        itemCode: "SP-FIFO", name: "Hàng FIFO", valuationMethod: "FIFO" })).id;
      items["NEG"] = (await createItem(c, tenantId, {
        itemCode: "SP-NEG", name: "Hàng cho âm", allowNegativeStock: true })).id;
      items["CONC"] = (await createItem(c, tenantId, {
        itemCode: "SP-CONC", name: "Hàng đồng thời" })).id;
      items["REV"] = (await createItem(c, tenantId, {
        itemCode: "SP-REV", name: "Hàng đảo" })).id;
      items["SVC"] = (await createItem(c, tenantId, {
        itemCode: "DV-001", name: "Dịch vụ", isStockItem: false })).id;
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("T-STK-1 tầng DB: nhập/xuất khớp bin + SLE, creation_seq tăng dần", async () => {
    const e1 = await post(move("MA", "10", "100"));
    expect(e1).toMatchObject({
      qtyAfterTransaction: "10", stockValue: "1000", valuationRate: "100",
      stockValueDifference: "1000", incomingRate: "100",
    });
    const e2 = await post(move("MA", "10", "120"));
    expect(e2).toMatchObject({ qtyAfterTransaction: "20", stockValue: "2200", valuationRate: "110" });
    const e3 = await post(move("MA", "-5"));
    expect(e3.cost).toBe("550");
    expect(e3).toMatchObject({
      qtyAfterTransaction: "15", stockValue: "1650", stockValueDifference: "-550",
      incomingRate: null,
    });
    const e4 = await post(move("MA", "5", "130"));
    expect(e4).toMatchObject({ qtyAfterTransaction: "20", stockValue: "2300", valuationRate: "115" });
    const seqs = [e1, e2, e3, e4].map((e) => Number(e.creationSeq));
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(4);
    expect(await bin("MA")).toMatchObject({
      actualQty: "20", stockValue: "2300", valuationRate: "115" });
    const ledger = await withTenant(db.pool, tenantId, (c) =>
      listStockLedger(c, tenantId, { itemId: items["MA"] ?? "", warehouseId }));
    expect(ledger.map((e) => e.actualQty)).toEqual(["10", "10", "-5", "5"]);
  });

  it("FIFO tầng DB: xuất 15 cost 1600, layer còn 5@120, Σlayer = bin value", async () => {
    await post(move("FIFO", "10", "100"));
    await post(move("FIFO", "10", "120"));
    const out = await post(move("FIFO", "-15"));
    expect(out.cost).toBe("1600");
    expect(await bin("FIFO")).toMatchObject({
      actualQty: "5", stockValue: "600", valuationRate: "120" });
    const layers = await withTenant(db.pool, tenantId, (c) =>
      listStockLayers(c, tenantId, items["FIFO"] ?? "", warehouseId));
    expect(layers).toHaveLength(1);
    expect(layers[0]).toMatchObject({ remainingQty: "5", rate: "120" });
  });

  it("xuất vượt tồn → INSUFFICIENT_STOCK, rollback không đổi bin/SLE; allow_negative được xuất âm", async () => {
    await expect(post(move("MA", "-999"))).rejects.toMatchObject({
      code: "INSUFFICIENT_STOCK" });
    expect(await bin("MA")).toMatchObject({ actualQty: "20", stockValue: "2300" });
    const ledger = await withTenant(db.pool, tenantId, (c) =>
      listStockLedger(c, tenantId, { itemId: items["MA"] ?? "", warehouseId }));
    expect(ledger).toHaveLength(4);
    const neg = await post(move("NEG", "-3"));
    expect(neg.qtyAfterTransaction).toBe("-3");
    expect(await bin("NEG")).toMatchObject({ actualQty: "-3" });
  });

  it("2 luồng đồng thời xuất 7 từ tồn 10: đúng 1 thành công, 1 INSUFFICIENT_STOCK, tồn cuối 3", async () => {
    await post(move("CONC", "10", "100"));
    const results = await Promise.allSettled([post(move("CONC", "-7")), post(move("CONC", "-7"))]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const failed = results.filter((r) => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect((failed[0] as PromiseRejectedResult).reason).toMatchObject({
      code: "INSUFFICIENT_STOCK" });
    expect(await bin("CONC")).toMatchObject({
      actualQty: "3", stockValue: "300", valuationRate: "100" });
  });

  it("hủy bằng entry đảo: đảo xuất khôi phục tồn/giá trị, đảo nhập về 0, đảo hai lần bị chặn", async () => {
    const receipt = await post(move("REV", "10", "100"));
    const out = await post(move("REV", "-4"));
    expect(await bin("REV")).toMatchObject({ actualQty: "6", stockValue: "600" });
    const reversal = await withTenant(db.pool, tenantId, (c) =>
      reverseStockEntry(c, tenantId, out.id, {
        postingDatetime: "2026-03-10T08:00:00+07:00",
        voucherType: "Stock Entry", voucherId: "SE-REV-1",
      }));
    expect(reversal.actualQty).toBe("4");
    expect(reversal.reversesEntryId).toBe(out.id);
    expect(await bin("REV")).toMatchObject({
      actualQty: "10", stockValue: "1000", valuationRate: "100" });
    await expect(withTenant(db.pool, tenantId, (c) =>
      reverseStockEntry(c, tenantId, out.id, {
        postingDatetime: "2026-03-11T08:00:00+07:00",
        voucherType: "Stock Entry", voucherId: "SE-REV-2",
      }))).rejects.toMatchObject({ code: "CONFLICT" });
    const undoReceipt = await withTenant(db.pool, tenantId, (c) =>
      reverseStockEntry(c, tenantId, receipt.id, {
        postingDatetime: "2026-03-12T08:00:00+07:00",
        voucherType: "Stock Entry", voucherId: "SE-REV-3",
      }));
    expect(undoReceipt.actualQty).toBe("-10");
    expect(undoReceipt.cost).toBe("1000");
    expect(await bin("REV")).toMatchObject({ actualQty: "0", stockValue: "0" });
    // Ledger chỉ tăng thêm entry đảo, entry gốc nguyên vẹn
    const ledger = await withTenant(db.pool, tenantId, (c) =>
      listStockLedger(c, tenantId, { itemId: items["REV"] ?? "", warehouseId }));
    expect(ledger.map((e) => e.actualQty)).toEqual(["10", "-4", "4", "-10"]);
  });

  it("RLS chéo tenant + validate kho nhóm/item không tồn kho", async () => {
    const otherLedger = await withTenant(db.pool, otherTenantId, (c) =>
      listStockLedger(c, otherTenantId, { itemId: items["MA"] ?? "", warehouseId }));
    expect(otherLedger).toHaveLength(0);
    const otherBin = await withTenant(db.pool, otherTenantId, (c) =>
      getBin(c, otherTenantId, items["MA"] ?? "", warehouseId));
    expect(otherBin).toBeNull();
    await expect(withTenant(db.pool, otherTenantId, (c) =>
      postStock(c, otherTenantId, { ...move("MA", "1", "100") })),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(post({ ...move("MA", "1", "100"), warehouseId: groupWarehouseId }))
      .rejects.toMatchObject({ code: "VALIDATION" });
    await expect(post(move("SVC", "1", "100"))).rejects.toMatchObject({
      code: "VALIDATION" });
  });
});
