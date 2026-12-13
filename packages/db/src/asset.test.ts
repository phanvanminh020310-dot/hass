import { assetCategoryDef, assetDef, assetDisposalDef, assetHandoverDef, assetMaintenanceDef, assetStocktakeDef, assetMovementDef, assetRepairDef, assetValueAdjustmentDef, purchaseInvoiceDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate, listAccounts } from "./accounts.js";
import { getAssetRecord, listAssetEvents, listDepreciationSchedule, postDueDepreciation, registerAssetHooks } from "./asset.js";
import { registerAssetDisposalHooks } from "./asset-disposal.js";
import { registerAssetHandoverHooks } from "./asset-handover.js";
import { registerAssetOpsHooks } from "./asset-ops.js";
import { assetRegisterSummary, listMaintenanceDue } from "./asset-reports.js";
import { syncChildren } from "./child.js";
import { listGLEntries } from "./gl.js";
import { registerInvoiceHooks } from "./invoice.js";
import { createItem } from "./items.js";
import { cancelDocument, createDocument, submitDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { createCostCenter } from "./dimensions.js";
import { createSupplier } from "./parties.js";
import { withTenant } from "./tenant.js";
import "./period.js";

describe("M8 Tài sản", () => {
  let db: TestDatabase; let tenantId = ""; let userId = "";
  const accountNumbers = new Map<string, string>();
  beforeAll(async () => {
    registerAssetHooks(); registerAssetOpsHooks(); registerAssetDisposalHooks(); registerAssetHandoverHooks(); registerInvoiceHooks();
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('T') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Công ty A','CTA') RETURNING id",
        [tenantId]);
      const companyId = r.rows[0]?.id ?? "";
      await applyChartTemplate(c, tenantId, companyId);
      for (const a of await listAccounts(c, tenantId, companyId)) {
        accountNumbers.set(a.id, a.accountNumber);
      }
      const u = await c.query<{ id: string }>(
        `INSERT INTO app_user (tenant_id,email,display_name,role)
         VALUES ($1,'kt@x.local','Kế toán','Accountant') RETURNING id`, [tenantId]);
      userId = u.rows[0]?.id ?? "";
      await c.query(
        "INSERT INTO site (tenant_id,company_id,name) VALUES ($1,$2,'Trụ sở'),($1,$2,'Chi nhánh B')",
        [tenantId, companyId]);
      await createSupplier(c, tenantId, { name: "Nhà cung cấp XYZ" });
      await createItem(c, tenantId, { itemCode: "MAY-001", name: "Máy móc" });
      const cat = await createDocument(c, tenantId, assetCategoryDef, {
        category_name: "Máy móc thiết bị", useful_life_months: 36,
        depreciation_method: "STRAIGHT_LINE",
      }, userId);
      await submitDocument(c, tenantId, assetCategoryDef, cat.id);
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  async function makeAsset(extra: Record<string, unknown> = {}) {
    return withTenant(db.pool, tenantId, async (c) => {
      const doc = await createDocument(c, tenantId, assetDef, {
        asset_name: "Máy CNC 01", company: "Công ty A",
        asset_category: "Máy móc thiết bị", supplier: "Nhà cung cấp XYZ",
        purchase_date: "2026-01-01", available_for_use_date: "2026-01-01",
        gross_purchase_amount: "12000000", salvage_value: "1200000",
        useful_life_months: 36, depreciation_method: "STRAIGHT_LINE",
        location: "Trụ sở", custodian: "Kế toán", ...extra,
      }, userId);
      return submitDocument(c, tenantId, assetDef, doc.id);
    });
  }

  it("T01 submit ghi Dr2110/Cr3310, status in_use, cancel đảo về 0", async () => {
    const doc = await makeAsset();
    expect(doc.name).toMatch(/^AST-\d{4}-\d{5}$/);
    expect(doc.data["status"]).toBe("Đang sử dụng");
    const rec = await withTenant(db.pool, tenantId, (c) =>
      getAssetRecord(c, tenantId, doc.name));
    expect(rec?.status).toBe("in_use");
    expect(rec?.cost).toBe("12000000.0000");
    expect(rec?.netBookValue).toBe("12000000.0000");
    const gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { voucherType: "Asset", voucherId: doc.name }));
    const by = new Map(gl.map((e) => [accountNumbers.get(e.accountId), e]));
    expect(Number(by.get("2110")?.debit)).toBe(12000000);
    expect(Number(by.get("3310")?.credit)).toBe(12000000);
    expect(by.get("3310")?.partyType).toBe("Supplier");
    await withTenant(db.pool, tenantId, (c) =>
      cancelDocument(c, tenantId, assetDef, doc.id));
    const after = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { voucherType: "Asset", voucherId: doc.name }));
    expect(after.reduce((s, e) => s + Number(e.debit) - Number(e.credit), 0)).toBe(0);
    const rec2 = await withTenant(db.pool, tenantId, (c) =>
      getAssetRecord(c, tenantId, doc.name));
    expect(rec2?.status).toBe("cancelled");
  });

  it("T01 mua từ Purchase Invoice: Cr3311 đối trừ, link chứng từ", async () => {
    const pi = await withTenant(db.pool, tenantId, async (c) => {
      const doc = await createDocument(c, tenantId, purchaseInvoiceDef, {
        company: "Công ty A", supplier: "Nhà cung cấp XYZ",
        posting_date: "2026-01-01",
      }, userId);
      await syncChildren(c, tenantId, doc.id, "items", [
        { data: { item_code: "MAY-001", qty: "1", rate: "12000000" } },
      ]);
      return submitDocument(c, tenantId, purchaseInvoiceDef, doc.id);
    });
    const doc = await makeAsset({ purchase_invoice: pi.name });
    const gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { voucherType: "Asset", voucherId: doc.name }));
    const by = new Map(gl.map((e) => [accountNumbers.get(e.accountId), e]));
    expect(Number(by.get("2110")?.debit)).toBe(12000000);
    expect(Number(by.get("3311")?.credit)).toBe(12000000);
  });

  it("T03 lịch 36 kỳ, post đến hạn idempotent, JE Dr6350/Cr2140", async () => {
    const doc = await makeAsset({ asset_name: "Máy tiện 02" });
    const schedule = await withTenant(db.pool, tenantId, (c) =>
      listDepreciationSchedule(c, tenantId, doc.name));
    expect(schedule).toHaveLength(36);
    expect(schedule[0]?.amount).toBe("300000.0000");
    expect(schedule[0]?.scheduleDate).toBe("2026-01-31");
    const first = await withTenant(db.pool, tenantId, (c) =>
      postDueDepreciation(c, tenantId, "2026-02-28"));
    const mine = first.filter((r) => r.assetName === doc.name);
    expect(mine).toHaveLength(2);
    const second = await withTenant(db.pool, tenantId, (c) =>
      postDueDepreciation(c, tenantId, "2026-02-28"));
    expect(second.filter((r) => r.assetName === doc.name)).toHaveLength(0);
    const rec = await withTenant(db.pool, tenantId, (c) =>
      getAssetRecord(c, tenantId, doc.name));
    expect(rec?.accumulatedDepreciation).toBe("600000.0000");
    expect(rec?.netBookValue).toBe("11400000.0000");
    const gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, {
        voucherType: "Depreciation Schedule",
        voucherId: `${doc.name}-1`,
      }));
    const by = new Map(gl.map((e) => [accountNumbers.get(e.accountId), e]));
    expect(Number(by.get("6350")?.debit)).toBe(300000);
    expect(Number(by.get("2140")?.credit)).toBe(300000);
  });
  it("T04 điều chuyển vị trí/người giữ, event bất biến, hủy khôi phục", async () => {
    const doc = await makeAsset({ asset_name: "Máy khoan 03" });
    const mv = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, assetMovementDef, {
        asset: doc.name, company: "Công ty A", movement_date: "2026-03-01",
        to_location: "Chi nhánh B", to_custodian: "Trưởng chi nhánh",
        purpose: "Điều chuyển sản xuất",
      }, userId);
      return submitDocument(c, tenantId, assetMovementDef, created.id);
    });
    let rec = await withTenant(db.pool, tenantId, (c) =>
      getAssetRecord(c, tenantId, doc.name));
    expect(rec?.location).toBe("Chi nhánh B");
    expect(rec?.custodian).toBe("Trưởng chi nhánh");
    const events = await withTenant(db.pool, tenantId, (c) =>
      listAssetEvents(c, tenantId, doc.name));
    expect(events.some((e) => e["event_type"] === "Điều chuyển"
      && e["from_location"] === "Trụ sở"
      && e["to_location"] === "Chi nhánh B")).toBe(true);
    await expect(withTenant(db.pool, tenantId, (c) => c.query(
      "UPDATE asset_event SET to_location='X' WHERE tenant_id=$1", [tenantId])))
      .rejects.toThrow(/append-only|permission denied/);
    await expect(withTenant(db.pool, tenantId, async (c) => {
      const bad = await createDocument(c, tenantId, assetMovementDef, {
        asset: doc.name, company: "Công ty A", movement_date: "2026-03-02",
        to_location: "Không tồn tại",
      }, userId);
      return submitDocument(c, tenantId, assetMovementDef, bad.id);
    })).rejects.toThrow(/Chi nhánh không tồn tại/);
    await withTenant(db.pool, tenantId, (c) =>
      cancelDocument(c, tenantId, assetMovementDef, mv.id));
    rec = await withTenant(db.pool, tenantId, (c) =>
      getAssetRecord(c, tenantId, doc.name));
    expect(rec?.location).toBe("Trụ sở");
    expect(rec?.custodian).toBe("Kế toán");
  });
  it("T05 bảo trì/sửa chữa chi phí/vốn hóa/điều chỉnh giá trị", async () => {
    const doc = await makeAsset({ asset_name: "Máy phay 04" });
    await withTenant(db.pool, tenantId, (c) =>
      postDueDepreciation(c, tenantId, "2026-01-31", doc.name));
    const maint = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, assetMaintenanceDef, {
        asset: doc.name, company: "Công ty A", maintenance_date: "2026-02-01",
        maintenance_type: "Bảo trì định kỳ", next_due_date: "2026-05-01",
        cost: "200000", description: "Thay dầu, kiểm tra trục",
      }, userId);
      return submitDocument(c, tenantId, assetMaintenanceDef, created.id);
    });
    expect(maint.docstatus).toBe(1);
    const repair = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, assetRepairDef, {
        asset: doc.name, company: "Công ty A", repair_date: "2026-02-02",
        cost: "500000", capitalize: false, payment_account: "1110",
        description: "Sửa motor",
      }, userId);
      return submitDocument(c, tenantId, assetRepairDef, created.id);
    });
    let gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { voucherType: "Asset Repair", voucherId: repair.name }));
    let by = new Map(gl.map((e) => [accountNumbers.get(e.accountId), e]));
    expect(Number(by.get("6420")?.debit)).toBe(500000);
    expect(Number(by.get("1110")?.credit)).toBe(500000);
    const cap = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, assetRepairDef, {
        asset: doc.name, company: "Công ty A", repair_date: "2026-02-03",
        cost: "3600000", capitalize: true, payment_account: "3310",
        description: "Nâng cấp trục chính",
      }, userId);
      return submitDocument(c, tenantId, assetRepairDef, created.id);
    });
    gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { voucherType: "Asset Repair", voucherId: cap.name }));
    by = new Map(gl.map((e) => [accountNumbers.get(e.accountId), e]));
    expect(Number(by.get("2110")?.debit)).toBe(3600000);
    const rec = await withTenant(db.pool, tenantId, (c) =>
      getAssetRecord(c, tenantId, doc.name));
    expect(rec?.cost).toBe("15600000.0000");
    const schedule = await withTenant(db.pool, tenantId, (c) =>
      listDepreciationSchedule(c, tenantId, doc.name));
    const pending = schedule.filter((r) => r.status === "pending");
    expect(pending).toHaveLength(35);
    expect(pending.reduce((sum, r) => sum + Number(r.amount), 0))
      .toBeCloseTo(14100000, 2);
    const doc2 = await makeAsset({ asset_name: "Xe nâng 05" });
    const adj = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, assetValueAdjustmentDef, {
        asset: doc2.name, company: "Công ty A", adjustment_date: "2026-02-01",
        adjustment_amount: "1200000", reason: "Đánh giá lại tăng",
      }, userId);
      return submitDocument(c, tenantId, assetValueAdjustmentDef, created.id);
    });
    gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, {
        voucherType: "Asset Value Adjustment", voucherId: adj.name }));
    by = new Map(gl.map((e) => [accountNumbers.get(e.accountId), e]));
    expect(Number(by.get("2110")?.debit)).toBe(1200000);
    expect(Number(by.get("4210")?.credit)).toBe(1200000);
    const rec2 = await withTenant(db.pool, tenantId, (c) =>
      getAssetRecord(c, tenantId, doc2.name));
    expect(rec2?.cost).toBe("13200000.0000");
  });
  it("T06 thanh lý prorata + lãi/lỗ đúng tính tay, hủy khôi phục", async () => {
    const doc = await makeAsset({ asset_name: "Máy ép 06" });
    await withTenant(db.pool, tenantId, (c) =>
      postDueDepreciation(c, tenantId, "2026-02-28", doc.name));
    const disposal = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, assetDisposalDef, {
        asset: doc.name, company: "Công ty A", disposal_date: "2026-03-15",
        disposal_type: "Bán thanh lý", proceeds: "11000000",
        proceeds_account: "1110", buyer: "Khách mua máy cũ",
      }, userId);
      return submitDocument(c, tenantId, assetDisposalDef, created.id);
    });
    expect(disposal.data["prorata_depreciation"]).toBe("145161.29");
    expect(disposal.data["net_book_value_at_disposal"]).toBe("11254838.71");
    expect(disposal.data["gain_loss"]).toBe("-254838.71");
    const gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, {
        voucherType: "Asset Disposal", voucherId: disposal.name }));
    const by = new Map(gl.map((e) => [accountNumbers.get(e.accountId), e]));
    expect(Number(by.get("2140")?.debit)).toBe(600000);
    expect(Number(by.get("6350")?.debit)).toBeCloseTo(145161.29, 2);
    expect(Number(by.get("1110")?.debit)).toBe(11000000);
    expect(Number(by.get("8110")?.debit)).toBeCloseTo(254838.71, 2);
    expect(Number(by.get("2110")?.credit)).toBe(12000000);
    let rec = await withTenant(db.pool, tenantId, (c) =>
      getAssetRecord(c, tenantId, doc.name));
    expect(rec?.status).toBe("disposed");
    const schedule = await withTenant(db.pool, tenantId, (c) =>
      listDepreciationSchedule(c, tenantId, doc.name));
    expect(schedule.filter((r) => r.status === "pending")).toHaveLength(0);
    await withTenant(db.pool, tenantId, (c) =>
      cancelDocument(c, tenantId, assetDisposalDef, disposal.id));
    rec = await withTenant(db.pool, tenantId, (c) =>
      getAssetRecord(c, tenantId, doc.name));
    expect(rec?.status).toBe("in_use");
    const after = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, {
        voucherType: "Asset Disposal", voucherId: disposal.name }));
    expect(after.reduce((sum, e) => sum + Number(e.debit) - Number(e.credit), 0))
      .toBeCloseTo(0, 2);
  });

  it("T06 bán lãi: proceeds > NBV ghi Có 7110", async () => {
    const doc = await makeAsset({ asset_name: "Máy cắt 07" });
    const disposal = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, assetDisposalDef, {
        asset: doc.name, company: "Công ty A", disposal_date: "2026-01-31",
        disposal_type: "Bán thanh lý", proceeds: "12500000",
        proceeds_account: "1120",
      }, userId);
      return submitDocument(c, tenantId, assetDisposalDef, created.id);
    });
    // prorata tháng 1 đủ 31/31 = 300000; NBV 11700000; lãi 800000
    expect(disposal.data["gain_loss"]).toBe("800000.00");
    const gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, {
        voucherType: "Asset Disposal", voucherId: disposal.name }));
    const gain = gl.find((e) => Number(e.credit) === 800000);
    expect(gain).toBeTruthy();
  });
  it("T07 kiểm kê tài sản + báo cáo sổ tài sản", async () => {
    const doc = await makeAsset({ asset_name: "Máy nén 08" });
    const doc2 = await makeAsset({ asset_name: "Máy sấy 09" });
    const stocktake = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, assetStocktakeDef, {
        company: "Công ty A", stocktake_date: "2026-03-31",
        location: "Trụ sở",
      }, userId);
      await syncChildren(c, tenantId, created.id, "items", [
        { data: { asset: doc.name, counted: true, condition: "Tốt" } },
        { data: { asset: doc2.name, counted: false, condition: "Không tìm thấy" } },
      ]);
      return submitDocument(c, tenantId, assetStocktakeDef, created.id);
    });
    expect(stocktake.data["total_counted"]).toBe(1);
    expect(stocktake.data["total_missing"]).toBe(1);
    const summary = await withTenant(db.pool, tenantId, (c) =>
      assetRegisterSummary(c, tenantId));
    expect(summary.inUseCount).toBeGreaterThanOrEqual(2);
    expect(Number(summary.totalCost)).toBeGreaterThan(0);
    expect(Number(summary.totalNetBookValue))
      .toBeCloseTo(Number(summary.totalCost)
        - Number(summary.totalAccumulated), 2);
    const events = await withTenant(db.pool, tenantId, (c) =>
      listAssetEvents(c, tenantId, doc2.name));
    expect(events.some((e) => e["event_type"] === "Kiểm kê")).toBe(true);
  });
  it("T08 phiếu bàn giao child + ký xác nhận sinh điều chuyển", async () => {
    const doc = await makeAsset({ asset_name: "Laptop 10" });
    const doc2 = await makeAsset({ asset_name: "Màn hình 11" });
    const handover = await withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, assetHandoverDef, {
        company: "Công ty A", handover_date: "2026-03-05",
        from_custodian: "Kế toán", to_custodian: "Nhân viên IT",
        to_location: "Chi nhánh B",
        handed_over_by: "Kế toán", received_by: "Nhân viên IT",
        confirmed: true,
      }, userId);
      await syncChildren(c, tenantId, created.id, "items", [
        { data: { asset: doc.name, condition: "Tốt" } },
        { data: { asset: doc2.name, condition: "Tốt" } },
      ]);
      return submitDocument(c, tenantId, assetHandoverDef, created.id);
    });
    expect(handover.docstatus).toBe(1);
    for (const name of [doc.name, doc2.name]) {
      const rec = await withTenant(db.pool, tenantId, (c) =>
        getAssetRecord(c, tenantId, name));
      expect(rec?.custodian).toBe("Nhân viên IT");
      expect(rec?.location).toBe("Chi nhánh B");
      const events = await withTenant(db.pool, tenantId, (c) =>
        listAssetEvents(c, tenantId, name));
      expect(events.some((e) => e["voucher_type"] === "Asset Handover"))
        .toBe(true);
    }
    await expect(withTenant(db.pool, tenantId, async (c) => {
      const created = await createDocument(c, tenantId, assetHandoverDef, {
        company: "Công ty A", handover_date: "2026-03-06",
        to_custodian: "Ai đó", confirmed: false,
      }, userId);
      await syncChildren(c, tenantId, created.id, "items", [
        { data: { asset: doc.name, condition: "Tốt" } },
      ]);
      return submitDocument(c, tenantId, assetHandoverDef, created.id);
    })).rejects.toThrow(/xác nhận/);
  });
  it("X1 khấu hao theo cost center + bảo trì đến hạn; X2 RLS chéo tenant", async () => {
    await withTenant(db.pool, tenantId, async (c) => {
      const comp = await c.query<{ id: string }>(
        "SELECT id FROM company WHERE tenant_id=$1 AND name='Công ty A'", [tenantId]);
      await createCostCenter(c, tenantId, {
        companyId: comp.rows[0]?.id ?? "", code: "CC-SX", name: "Sản xuất",
      }).catch(() => undefined);
    });
    const doc = await makeAsset({ asset_name: "Máy CNC CC", cost_center: "CC-SX" });
    await withTenant(db.pool, tenantId, (c) =>
      postDueDepreciation(c, tenantId, "2026-01-31", doc.name));
    const gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, {
        voucherType: "Depreciation Schedule", voucherId: `${doc.name}-1` }));
    expect(gl.some((e) => e.costCenterId)).toBe(true);
    const due = await withTenant(db.pool, tenantId, (c) =>
      listMaintenanceDue(c, tenantId, "2026-06-01"));
    expect(due.some((d) => d.nextDueDate === "2026-05-01")).toBe(true);
    const other = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('B') RETURNING id");
    const otherId = other.rows[0]?.id ?? "";
    const seen = await withTenant(db.pool, otherId, async (c) => {
      const a = await c.query("SELECT 1 FROM asset_record WHERE name=$1", [doc.name]);
      const s2 = await c.query(
        "SELECT 1 FROM depreciation_schedule WHERE asset_name=$1", [doc.name]);
      return { assets: a.rows.length, schedule: s2.rows.length };
    });
    expect(seen).toEqual({ assets: 0, schedule: 0 });
  });
});
