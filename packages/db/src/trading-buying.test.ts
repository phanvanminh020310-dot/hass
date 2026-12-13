import {
  materialRequestDef, purchaseInvoiceDef, purchaseOrderDef,
  purchaseReceiptDef, requestForQuotationDef, supplierQuotationDef,
} from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate, listAccounts } from "./accounts.js";
import { listChildren, syncChildren } from "./child.js";
import { listGLEntries } from "./gl.js";
import { registerInvoiceHooks } from "./invoice.js";
import { createItem } from "./items.js";
import {
  createDocument, getDocument, submitDocument,
} from "./lifecycle.js";
import { mapDocument } from "./mapping.js";
import { migrate } from "./migrate.js";
import { createSupplier } from "./parties.js";
import { getBin } from "./stock.js";
import { registerStockReceiptDeliveryHooks } from "./stock-receipt-delivery.js";
import { withTenant } from "./tenant.js";
import { registerTradingHooks } from "./trading.js";
import { createWarehouse } from "./warehouse.js";
import "./period.js";

describe("M7-T04 chuỗi MR → RFQ → SQ → PO → PR → PI", () => {
  let db: TestDatabase; let tenantId = ""; let userId = "";
  let warehouseId = ""; let itemId = "";
  const accounts: Record<string, string> = {};
  const get = (id: string) => withTenant(db.pool, tenantId, (c) =>
    getDocument(c, tenantId, id));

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
         VALUES ($1,'mua@x.local','Mua hàng','Stock User') RETURNING id`, [tenantId]);
      userId = u.rows[0]?.id ?? "";
      const root = await createWarehouse(c, tenantId, {
        companyId, name: "Tất cả kho", code: "ALL", isGroup: true });
      warehouseId = (await createWarehouse(c, tenantId, {
        companyId, name: "Kho chính", code: "KHO-CHINH", parentId: root.id })).id;
      itemId = (await createItem(c, tenantId, {
        itemCode: "SP-001", name: "Sản phẩm 1" })).id;
      await createSupplier(c, tenantId, { name: "NCC Rẻ" });
      await createSupplier(c, tenantId, { name: "NCC Đắt" });
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("MR100 → RFQ 2 NCC → SQ 600/650 → PO từ SQ rẻ → PR60/PI60 → PR40/PI40", async () => {
    const mr = await withTenant(db.pool, tenantId, async (c) => {
      const doc = await createDocument(c, tenantId, materialRequestDef, {
        company: "Công ty A", material_request_type: "Purchase",
        posting_date: "2026-03-01", warehouse: "KHO-CHINH",
      }, userId);
      await syncChildren(c, tenantId, doc.id, "items", [{ data: {
        item_code: "SP-001", qty: "100", warehouse: "KHO-CHINH",
      } }]);
      return submitDocument(c, tenantId, materialRequestDef, doc.id);
    });
    const rfq = await withTenant(db.pool, tenantId, async (c) => {
      const mapped = await mapDocument(c, tenantId, {
        sourceId: mr.id, targetDoctype: "Request for Quotation", ownerId: userId,
        extraData: { posting_date: "2026-03-02" },
      });
      await syncChildren(c, tenantId, mapped.id, "suppliers", [
        { data: { supplier: "NCC Rẻ" } }, { data: { supplier: "NCC Đắt" } },
      ]);
      return submitDocument(c, tenantId, requestForQuotationDef, mapped.id);
    });

    async function quote(supplier: string, rate: string) {
      return withTenant(db.pool, tenantId, async (c) => {
        const mapped = await mapDocument(c, tenantId, {
          sourceId: rfq.id, targetDoctype: "Supplier Quotation", ownerId: userId,
          extraData: { posting_date: "2026-03-03", supplier },
        });
        const lines = await listChildren(c, tenantId, mapped.id, "items");
        await syncChildren(c, tenantId, mapped.id, "items",
          lines.map((row) => ({ id: row.id, data: { ...row.data, rate } })));
        await syncChildren(c, tenantId, mapped.id, "taxes", [{ data: {
          charge_type: "ON_NET_TOTAL", rate: "10", description: "VAT 10%",
        } }]);
        return submitDocument(c, tenantId, supplierQuotationDef, mapped.id);
      });
    }
    const sqCheap = await quote("NCC Rẻ", "600");
    const sqExpensive = await quote("NCC Đắt", "650");
    expect(sqCheap.data["grand_total"]).toBe("66000");
    expect(sqExpensive.data["grand_total"]).toBe("71500");
    const rfqSuppliers = await withTenant(db.pool, tenantId, (c) =>
      listChildren(c, tenantId, rfq.id, "suppliers"));
    expect(rfqSuppliers.map((r) => r.data["quote_status"]))
      .toEqual(["Đã báo giá", "Đã báo giá"]);

    const po = await withTenant(db.pool, tenantId, async (c) => {
      const mapped = await mapDocument(c, tenantId, {
        sourceId: sqCheap.id, targetDoctype: "Purchase Order", ownerId: userId,
        extraData: { posting_date: "2026-03-04" },
      });
      return submitDocument(c, tenantId, purchaseOrderDef, mapped.id);
    });
    expect(po.data).toMatchObject({
      grand_total: "66000", per_received: "0", per_billed: "0" });
    expect((await get(sqCheap.id)).data).toMatchObject({ per_ordered: "100" });
    expect((await get(mr.id)).data).toMatchObject({ per_ordered: "100" });

    const pr1 = await withTenant(db.pool, tenantId, async (c) => {
      const poLines = await listChildren(c, tenantId, po.id, "items");
      const mapped = await mapDocument(c, tenantId, {
        sourceId: po.id, targetDoctype: "Purchase Receipt", ownerId: userId,
        qtyByLine: { [poLines[0]?.id ?? ""]: "60" },
        extraData: { posting_date: "2026-03-05" },
      });
      return submitDocument(c, tenantId, purchaseReceiptDef, mapped.id);
    });
    expect(pr1.data["total_amount"]).toBe("36000");
    expect((await get(po.id)).data).toMatchObject({ per_received: "60" });

    const pi1 = await withTenant(db.pool, tenantId, async (c) => {
      const mapped = await mapDocument(c, tenantId, {
        sourceId: pr1.id, targetDoctype: "Purchase Invoice", ownerId: userId,
        extraData: { posting_date: "2026-03-06", due_date: "2026-04-05" },
      });
      return submitDocument(c, tenantId, purchaseInvoiceDef, mapped.id);
    });
    expect(pi1.data["grand_total"]).toBe("39600");
    expect((await get(po.id)).data).toMatchObject({ per_billed: "60" });
    expect((await get(pr1.id)).data).toMatchObject({ per_billed: "100" });
    // PI ghi Nợ SRBNB 36000 đối trừ PR, Nợ thuế 3600, Có phải trả 39600.
    const piGl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { voucherType: "Purchase Invoice", voucherId: pi1.name }));
    expect(piGl.find((e) => e.accountId === accounts["3311"])?.debit).toBe("36000.0000");

    const pr2 = await withTenant(db.pool, tenantId, async (c) => {
      const mapped = await mapDocument(c, tenantId, {
        sourceId: po.id, targetDoctype: "Purchase Receipt", ownerId: userId,
        extraData: { posting_date: "2026-03-07" },
      });
      return submitDocument(c, tenantId, purchaseReceiptDef, mapped.id);
    });
    expect(pr2.data["total_amount"]).toBe("24000");
    const pi2 = await withTenant(db.pool, tenantId, async (c) => {
      const mapped = await mapDocument(c, tenantId, {
        sourceId: po.id, targetDoctype: "Purchase Invoice", ownerId: userId,
        extraData: { posting_date: "2026-03-08", due_date: "2026-04-07" },
      });
      return submitDocument(c, tenantId, purchaseInvoiceDef, mapped.id);
    });
    expect(pi2.data["grand_total"]).toBe("26400");
    expect((await get(po.id)).data).toMatchObject({
      per_received: "100", per_billed: "100", status: "Hoàn thành" });
    const bin = await withTenant(db.pool, tenantId, (c) =>
      getBin(c, tenantId, itemId, warehouseId));
    expect(bin).toMatchObject({ actualQty: "100", stockValue: "60000" });
  });
});
