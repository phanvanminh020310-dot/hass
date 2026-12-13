import {
  deliveryNoteDef, purchaseReceiptDef, salesInvoiceDef, salesOrderDef,
} from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate, listAccounts } from "./accounts.js";
import { syncChildren } from "./child.js";
import { listGLEntries } from "./gl.js";
import { createItem } from "./items.js";
import {
  cancelDocument, createDocument, getDocument, submitDocument,
} from "./lifecycle.js";
import { mapDocument } from "./mapping.js";
import { migrate } from "./migrate.js";
import { createCustomer, createSupplier } from "./parties.js";
import { registerInvoiceHooks } from "./invoice.js";
import { getBin } from "./stock.js";
import { registerStockReceiptDeliveryHooks } from "./stock-receipt-delivery.js";
import { reservedQty } from "./stock-reservation.js";
import { withTenant } from "./tenant.js";
import { registerTradingHooks } from "./trading.js";
import { createWarehouse } from "./warehouse.js";
import "./period.js";

describe("M7-T03 chuỗi SO → DN → SI giao/bill từng phần", () => {
  let db: TestDatabase; let tenantId = ""; let userId = "";
  let warehouseId = ""; let itemId = "";
  const accounts: Record<string, string> = {};
  let soId = ""; let soName = "";

  const get = (id: string) => withTenant(db.pool, tenantId, (c) =>
    getDocument(c, tenantId, id));
  const bin = () => withTenant(db.pool, tenantId, (c) =>
    getBin(c, tenantId, itemId, warehouseId));
  const reserved = () => withTenant(db.pool, tenantId, (c) =>
    reservedQty(c, tenantId, itemId, warehouseId));

  beforeAll(async () => {
    registerTradingHooks(); registerStockReceiptDeliveryHooks();
    registerInvoiceHooks();
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('T') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const comp = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Công ty A','CTA') RETURNING id",
        [tenantId]);
      const companyId = comp.rows[0]?.id ?? "";
      await applyChartTemplate(c, tenantId, companyId);
      for (const a of await listAccounts(c, tenantId, companyId)) {
        accounts[a.accountNumber] = a.id;
      }
      const u = await c.query<{ id: string }>(
        `INSERT INTO app_user (tenant_id,email,display_name,role)
         VALUES ($1,'ban@x.local','Bán hàng','Sales User') RETURNING id`, [tenantId]);
      userId = u.rows[0]?.id ?? "";
      const root = await createWarehouse(c, tenantId, {
        companyId, name: "Tất cả kho", code: "ALL", isGroup: true });
      warehouseId = (await createWarehouse(c, tenantId, {
        companyId, name: "Kho chính", code: "KHO-CHINH", parentId: root.id })).id;
      itemId = (await createItem(c, tenantId, {
        itemCode: "SP-001", name: "Sản phẩm 1" })).id;
      await createSupplier(c, tenantId, { name: "Nhà cung cấp XYZ" });
      await createCustomer(c, tenantId, { name: "Công ty ABC" });
      const pr = await createDocument(c, tenantId, purchaseReceiptDef, {
        company: "Công ty A", supplier: "Nhà cung cấp XYZ",
        posting_date: "2026-03-01", warehouse: "KHO-CHINH",
      }, userId);
      await syncChildren(c, tenantId, pr.id, "items",
        [{ data: { item_code: "SP-001", qty: "100", basic_rate: "600" } }]);
      await submitDocument(c, tenantId, purchaseReceiptDef, pr.id);
      const so = await createDocument(c, tenantId, salesOrderDef, {
        company: "Công ty A", customer: "Công ty ABC",
        posting_date: "2026-03-02", warehouse: "KHO-CHINH",
      }, userId);
      await syncChildren(c, tenantId, so.id, "items", [{ data: {
        item_code: "SP-001", qty: "100", rate: "1000", warehouse: "KHO-CHINH",
      } }]);
      await syncChildren(c, tenantId, so.id, "taxes", [{ data: {
        charge_type: "ON_NET_TOTAL", rate: "10", description: "VAT 10%",
      } }]);
      const submitted = await submitDocument(c, tenantId, salesOrderDef, so.id);
      soId = submitted.id; soName = submitted.name;
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("giao 40 → bill 40 → giao 60 → bill 60: SO Hoàn thành 100/100", async () => {
    expect(await reserved()).toBe("100");
    const dn1 = await withTenant(db.pool, tenantId, async (c) => {
      const soLines = await c.query<{ id: string }>(
        `SELECT id FROM document_child WHERE tenant_id=$1 AND parent_id=$2
         AND fieldname='items'`, [tenantId, soId]);
      const mapped = await mapDocument(c, tenantId, {
        sourceId: soId, targetDoctype: "Delivery Note", ownerId: userId,
        qtyByLine: { [soLines.rows[0]?.id ?? ""]: "40" },
        extraData: { posting_date: "2026-03-03" },
      });
      return submitDocument(c, tenantId, deliveryNoteDef, mapped.id);
    });
    // COGS 40×600 = 24000, tồn 60, reservation còn 60.
    expect(dn1.data["total_amount"]).toBe("24000");
    expect((await bin())?.actualQty).toBe("60");
    expect(await reserved()).toBe("60");
    expect((await get(soId)).data).toMatchObject({
      per_delivered: "40", per_billed: "0" });

    const si1 = await withTenant(db.pool, tenantId, async (c) => {
      const mapped = await mapDocument(c, tenantId, {
        sourceId: dn1.id, targetDoctype: "Sales Invoice", ownerId: userId,
        extraData: { posting_date: "2026-03-04", due_date: "2026-04-03" },
      });
      return submitDocument(c, tenantId, salesInvoiceDef, mapped.id);
    });
    // Bill 40@1000 + VAT 10% = 44000 (dòng thuế kế thừa SO → DN → SI).
    expect(si1.data["grand_total"]).toBe("44000");
    expect((await get(soId)).data).toMatchObject({
      per_delivered: "40", per_billed: "40" });
    expect((await get(dn1.id)).data).toMatchObject({ per_billed: "100" });

    const dn2 = await withTenant(db.pool, tenantId, async (c) => {
      const mapped = await mapDocument(c, tenantId, {
        sourceId: soId, targetDoctype: "Delivery Note", ownerId: userId,
        extraData: { posting_date: "2026-03-05" },
      });
      return submitDocument(c, tenantId, deliveryNoteDef, mapped.id);
    });
    expect(dn2.data["total_amount"]).toBe("36000");
    expect((await bin())?.actualQty).toBe("0");
    expect(await reserved()).toBe("0");
    const si2 = await withTenant(db.pool, tenantId, async (c) => {
      const mapped = await mapDocument(c, tenantId, {
        sourceId: soId, targetDoctype: "Sales Invoice", ownerId: userId,
        extraData: { posting_date: "2026-03-06", due_date: "2026-04-05" },
      });
      return submitDocument(c, tenantId, salesInvoiceDef, mapped.id);
    });
    expect(si2.data["grand_total"]).toBe("66000");
    expect((await get(soId)).data).toMatchObject({
      per_delivered: "100", per_billed: "100", status: "Hoàn thành" });

    // Hủy DN2 khi SI2 còn ghi sổ tham chiếu SO (không phải DN2) — DN2 hủy
    // được, per_delivered về 40, tồn khôi phục 60, reservation giữ lại 60.
    await withTenant(db.pool, tenantId, (c) =>
      cancelDocument(c, tenantId, deliveryNoteDef, dn2.id));
    expect((await get(soId)).data).toMatchObject({ per_delivered: "40" });
    expect((await bin())?.actualQty).toBe("60");
    expect(await reserved()).toBe("60");

    // Hủy DN1 bị chặn vì SI1 đã ghi sổ tham chiếu DN1.
    await expect(withTenant(db.pool, tenantId, (c) =>
      cancelDocument(c, tenantId, deliveryNoteDef, dn1.id)),
    ).rejects.toMatchObject({ code: "LINKED_DOCUMENTS" });
    // GL COGS ròng = 24000 (DN1) sau khi DN2 đảo.
    const gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { voucherType: "Delivery Note", voucherId: dn1.name }));
    expect(gl.find((e) => e.accountId === accounts["6320"])?.debit
      ?? gl.find((e) => e.debit !== "0.0000")?.debit).toBe("24000.0000");
    expect(soName).toContain("SO-");
  });
});
