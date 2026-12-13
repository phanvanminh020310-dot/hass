import { purchaseOrderDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate } from "./accounts.js";
import { syncChildren } from "./child.js";
import { createItem } from "./items.js";
import { createDocument, submitDocument } from "./lifecycle.js";
import { setTradingSetting } from "./links.js";
import { migrate } from "./migrate.js";
import { createSupplier } from "./parties.js";
import { withTenant } from "./tenant.js";
import { registerTradingHooks } from "./trading.js";
import {
  approvePo, rejectPo, requestPoApproval,
} from "./trading-approval.js";
import { listInbox } from "./workflow.js";
import "./period.js";

describe("M7-T06 workflow phê duyệt PO theo giá trị", () => {
  let db: TestDatabase; let tenantId = ""; let buyerId = ""; let managerId = "";

  beforeAll(async () => {
    registerTradingHooks();
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('T') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const comp = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Công ty A','CTA') RETURNING id",
        [tenantId]);
      await applyChartTemplate(c, tenantId, comp.rows[0]?.id ?? "");
      for (const [email, name, role] of [
        ["mua@x.local", "Mua hàng", "Stock User"],
        ["sep@x.local", "Quản lý", "System Manager"],
      ] as const) {
        const u = await c.query<{ id: string }>(
          `INSERT INTO app_user (tenant_id,email,display_name,role)
           VALUES ($1,$2,$3,$4) RETURNING id`, [tenantId, email, name, role]);
        if (role === "Stock User") buyerId = u.rows[0]?.id ?? "";
        else managerId = u.rows[0]?.id ?? "";
      }
      await createItem(c, tenantId, { itemCode: "SP-001", name: "Sản phẩm 1" });
      await createSupplier(c, tenantId, { name: "Nhà cung cấp XYZ" });
      await setTradingSetting(c, tenantId, { poApprovalThreshold: "50000" });
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  async function makePO(qty: string) {
    return withTenant(db.pool, tenantId, async (c) => {
      const po = await createDocument(c, tenantId, purchaseOrderDef, {
        company: "Công ty A", supplier: "Nhà cung cấp XYZ",
        posting_date: "2026-03-02",
      }, buyerId);
      await syncChildren(c, tenantId, po.id, "items", [{ data: {
        item_code: "SP-001", qty, rate: "600",
      } }]);
      await syncChildren(c, tenantId, po.id, "taxes", [{ data: {
        charge_type: "ON_NET_TOTAL", rate: "10", description: "VAT 10%",
      } }]);
      return po;
    });
  }

  it("PO 66000 > ngưỡng 50000: submit chặn, tự duyệt chặn, quản lý duyệt → qua", async () => {
    const po = await makePO("100");
    await expect(withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, purchaseOrderDef, po.id)),
    ).rejects.toThrowError(/ngưỡng phê duyệt/);

    const requested = await withTenant(db.pool, tenantId, (c) =>
      requestPoApproval(c, tenantId, po.id,
        { id: buyerId, roles: ["Stock User"] }));
    expect(requested.data["approval_status"]).toBe("Chờ duyệt");
    const inbox = await withTenant(db.pool, tenantId, (c) =>
      listInbox(c, tenantId, ["System Manager"]));
    expect(inbox.some((task) => task.documentId === po.id)).toBe(true);

    // Người mua tự duyệt (kể cả có role quản lý) bị chặn.
    await expect(withTenant(db.pool, tenantId, (c) =>
      approvePo(c, tenantId, po.id,
        { id: buyerId, roles: ["System Manager"] })),
    ).rejects.toThrowError(/tự duyệt|Không được/);
    // Role không có quyền duyệt bị chặn.
    await expect(withTenant(db.pool, tenantId, (c) =>
      approvePo(c, tenantId, po.id, { id: managerId, roles: ["Stock User"] })),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const approved = await withTenant(db.pool, tenantId, (c) =>
      approvePo(c, tenantId, po.id,
        { id: managerId, roles: ["System Manager"] }));
    expect(approved.data).toMatchObject({
      approval_status: "Đã duyệt", approved_by: managerId });
    const submitted = await withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, purchaseOrderDef, po.id));
    expect(submitted.docstatus).toBe(1);
    expect(submitted.data["grand_total"]).toBe("66000");
  });

  it("PO nhỏ dưới ngưỡng không cần duyệt; PO bị từ chối không submit được", async () => {
    const small = await makePO("10");
    const submitted = await withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, purchaseOrderDef, small.id));
    expect(submitted.data["approval_status"]).toBe("Không cần duyệt");

    const big = await makePO("100");
    await withTenant(db.pool, tenantId, (c) =>
      requestPoApproval(c, tenantId, big.id,
        { id: buyerId, roles: ["Stock User"] }));
    const rejected = await withTenant(db.pool, tenantId, (c) =>
      rejectPo(c, tenantId, big.id,
        { id: managerId, roles: ["Accountant"] }));
    expect(rejected.data["approval_status"]).toBe("Từ chối");
    await expect(withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, purchaseOrderDef, big.id)),
    ).rejects.toThrowError(/ngưỡng phê duyệt/);
  });
});
