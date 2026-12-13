import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createItem, listItems } from "./items.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";
import { createWarehouse, listWarehouses } from "./warehouse.js";

describe("M6-T01 Warehouse/Bin/SLE schema §4.7", () => {
  let db: TestDatabase;
  let tenantId = ""; let otherTenantId = ""; let companyId = "";
  let itemId = ""; let warehouseId = ""; let sleId = "";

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
      const item = await createItem(c, tenantId, {
        itemCode: "SP-001", name: "Sản phẩm 1", valuationMethod: "FIFO",
        allowNegativeStock: true,
      });
      itemId = item.id;
      const root = await createWarehouse(c, tenantId, {
        companyId, name: "Tất cả kho", code: "ALL", isGroup: true,
      });
      const wh = await createWarehouse(c, tenantId, {
        companyId, name: "Kho chính", code: "KHO-CHINH", parentId: root.id,
      });
      warehouseId = wh.id;
      expect(wh.path).toBe("ALL.KHO_CHINH");
      expect(wh.isGroup).toBe(false);
      const sle = await c.query<{ id: string; creation_seq: string }>(
        `INSERT INTO stock_ledger_entry (tenant_id, company_id, item_id, warehouse_id,
           posting_datetime, actual_qty, incoming_rate, valuation_rate,
           qty_after_transaction, stock_value, stock_value_difference,
           voucher_type, voucher_id)
         VALUES ($1,$2,$3,$4,'2026-03-01T08:00:00+07',10,100,100,10,1000,1000,
           'Stock Entry','SE-00001') RETURNING id, creation_seq::text`,
        [tenantId, companyId, itemId, warehouseId]);
      sleId = sle.rows[0]?.id ?? "";
      expect(Number(sle.rows[0]?.creation_seq)).toBeGreaterThan(0);
      await c.query(
        `INSERT INTO bin (tenant_id, company_id, item_id, warehouse_id,
           actual_qty, stock_value, valuation_rate) VALUES ($1,$2,$3,$4,10,1000,100)`,
        [tenantId, companyId, itemId, warehouseId]);
      await c.query(
        `INSERT INTO stock_layer (tenant_id, company_id, item_id, warehouse_id,
           remaining_qty, rate, receipt_ledger_id) VALUES ($1,$2,$3,$4,10,100,$5)`,
        [tenantId, companyId, itemId, warehouseId, sleId]);
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("warehouse cây ltree + item có valuation_method/allow_negative_stock", async () => {
    const warehouses = await withTenant(db.pool, tenantId, (c) =>
      listWarehouses(c, tenantId, companyId));
    expect(warehouses.map((w) => w.path)).toEqual(["ALL", "ALL.KHO_CHINH"]);
    const items = await withTenant(db.pool, tenantId, (c) => listItems(c, tenantId));
    expect(items[0]?.valuationMethod).toBe("FIFO");
    expect(items[0]?.allowNegativeStock).toBe(true);
    // valuation_method ngoài MOVING_AVERAGE|FIFO bị CHECK chặn
    await expect(withTenant(db.pool, tenantId, (c) => c.query(
      "UPDATE item SET valuation_method='LIFO' WHERE tenant_id=$1", [tenantId]),
    )).rejects.toThrow(/valuation_method/);
  });

  it("RLS: tenant khác không thấy warehouse/bin/SLE/layer, ghi chéo bị chặn", async () => {
    const counts = await withTenant(db.pool, otherTenantId, async (c) => {
      const r = await c.query<{ w: string; b: string; s: string; l: string }>(
        `SELECT (SELECT count(*) FROM warehouse)::text AS w,
                (SELECT count(*) FROM bin)::text AS b,
                (SELECT count(*) FROM stock_ledger_entry)::text AS s,
                (SELECT count(*) FROM stock_layer)::text AS l`);
      return r.rows[0];
    });
    expect(counts).toEqual({ w: "0", b: "0", s: "0", l: "0" });
    await expect(withTenant(db.pool, otherTenantId, (c) => c.query(
      `INSERT INTO bin (tenant_id, company_id, item_id, warehouse_id)
       VALUES ($1,$2,$3,$4)`, [tenantId, companyId, itemId, warehouseId]),
    )).rejects.toThrow(/row-level security/);
  });

  it("SLE append-only: UPDATE/DELETE bị trigger chặn; actual_qty=0 bị CHECK chặn", async () => {
    await expect(withTenant(db.pool, tenantId, (c) => c.query(
      "UPDATE stock_ledger_entry SET actual_qty=99 WHERE id=$1", [sleId]),
    )).rejects.toThrow(/append-only/);
    await expect(withTenant(db.pool, tenantId, (c) => c.query(
      "DELETE FROM stock_ledger_entry WHERE id=$1", [sleId]),
    )).rejects.toThrow(/append-only/);
    await expect(withTenant(db.pool, tenantId, (c) => c.query(
      `INSERT INTO stock_ledger_entry (tenant_id, company_id, item_id, warehouse_id,
         posting_datetime, actual_qty, valuation_rate, qty_after_transaction,
         stock_value, stock_value_difference, voucher_type, voucher_id)
       VALUES ($1,$2,$3,$4,now(),0,100,10,1000,0,'Stock Entry','SE-00002')`,
      [tenantId, companyId, itemId, warehouseId]),
    )).rejects.toThrow(/actual_qty/);
  });

  it("bin unique (tenant,item,warehouse); layer remaining_qty không âm; warehouse code trùng bị chặn", async () => {
    await expect(withTenant(db.pool, tenantId, (c) => c.query(
      `INSERT INTO bin (tenant_id, company_id, item_id, warehouse_id)
       VALUES ($1,$2,$3,$4)`, [tenantId, companyId, itemId, warehouseId]),
    )).rejects.toThrow(/bin_tenant_item_warehouse_key|duplicate key/);
    await expect(withTenant(db.pool, tenantId, (c) => c.query(
      `INSERT INTO stock_layer (tenant_id, company_id, item_id, warehouse_id,
         remaining_qty, rate, receipt_ledger_id) VALUES ($1,$2,$3,$4,-1,100,$5)`,
      [tenantId, companyId, itemId, warehouseId, sleId]),
    )).rejects.toThrow(/remaining_qty|stock_layer_receipt/);
    await expect(withTenant(db.pool, tenantId, (c) =>
      createWarehouse(c, tenantId, { companyId, name: "Kho khác", code: "KHO-CHINH" }),
    )).rejects.toThrow(/duplicate key|unique/);
  });
});
