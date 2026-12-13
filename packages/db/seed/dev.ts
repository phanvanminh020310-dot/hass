import { randomBytes, scryptSync } from "node:crypto";
import { assetCategoryDef, assetDef, taskDef } from "@hass/meta";
import type { Pool } from "pg";
import { createDocument, submitDocument } from "../src/lifecycle.js";
import { registerAssetHooks } from "../src/asset.js";
import { applyChartTemplate } from "../src/accounts.js";
import { createCurrency, createFiscalYear, updateCompanyDefaults } from "../src/accounting-master.js";
import { createAccountingDimension, createCostCenter, listCostCenters } from "../src/dimensions.js";
import { withTenant } from "../src/tenant.js";
import { createItem, createItemGroup, createPriceList, createUom, createItemPrice } from "../src/items.js";
import { createCustomer, createSupplier } from "../src/parties.js";
import { createTaxTemplate } from "../src/tax-templates.js";
import { createBankAccount } from "../src/bank.js";
import { listAccounts } from "../src/accounts.js";
import { createWarehouse, listWarehouses } from "../src/warehouse.js";

/**
 * Seed dữ liệu dev/test (P6: chỉ dùng cho dev/test, không vào production).
 * Idempotent: chạy lại không nhân đôi nhờ khóa tự nhiên + ON CONFLICT DO NOTHING.
 */
export async function seedDev(pool: Pool): Promise<{ tenantId: string }> {
  const existing = await pool.query<{ id: string }>(
    "SELECT id FROM tenant WHERE name = 'Doanh nghiệp mẫu' LIMIT 1",
  );
  let tenantId = existing.rows[0]?.id;
  if (!tenantId) {
    const inserted = await pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('Doanh nghiệp mẫu') RETURNING id",
    );
    tenantId = inserted.rows[0]?.id ?? "";
  }

  await withTenant(pool, tenantId, async (client) => {
    const companies: Array<[string, string]> = [
      ["Công ty Thương mại Mẫu", "CTM"],
      ["Công ty Sản xuất Mẫu", "CSM"],
    ];
    const companyIds = new Map<string, string>();
    for (const [name, abbr] of companies) {
      await client.query(
        "INSERT INTO company (tenant_id, name, abbr) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, abbr) DO NOTHING",
        [tenantId, name, abbr],
      );
      const r = await client.query<{ id: string }>(
        "SELECT id FROM company WHERE tenant_id = $1 AND abbr = $2",
        [tenantId, abbr],
      );
      companyIds.set(abbr, r.rows[0]?.id ?? "");
    }

    const sites: Array<[string, string]> = [
      ["CTM", "Chi nhánh Hà Nội"],
      ["CTM", "Chi nhánh TP. Hồ Chí Minh"],
      ["CSM", "Nhà máy Bình Dương"],
    ];
    for (const [abbr, name] of sites) {
      const exists = await client.query("SELECT id FROM site WHERE tenant_id = $1 AND name = $2", [
        tenantId,
        name,
      ]);
      if (exists.rows.length === 0) {
        await client.query("INSERT INTO site (tenant_id, company_id, name) VALUES ($1, $2, $3)", [
          tenantId,
          companyIds.get(abbr),
          name,
        ]);
      }
    }

    const users: Array<[string, string, string]> = [
      ["admin@mau.local", "Quản trị hệ thống", "System Manager"],
      ["ketoan@mau.local", "Kế toán trưởng", "Accountant"],
      ["banhang@mau.local", "Nhân viên bán hàng", "Sales User"],
      ["kho@mau.local", "Thủ kho", "Stock User"],
    ];
    // Mật khẩu dev dùng chung "hass-dev" (chỉ seed dev/test, P6); hash scrypt.
    const salt = randomBytes(16).toString("hex");
    const passwordHash = `${salt}:${scryptSync("hass-dev", salt, 64).toString("hex")}`;
    for (const [email, displayName, role] of users) {
      await client.query(
        `INSERT INTO app_user (tenant_id, email, display_name, role, password_hash) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, email) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
        [tenantId, email, displayName, role, passwordHash],
      );
    }

    // Kế toán mẫu dev (M3): tiền tệ, năm tài chính, sơ đồ tài khoản cho từng company.
    await createCurrency(client, tenantId, { code: "VND", name: "Đồng Việt Nam", symbol: "₫", precision: 0 });
    await createCurrency(client, tenantId, { code: "USD", name: "Đô la Mỹ", symbol: "$", precision: 2 });
    for (const companyId of companyIds.values()) {
      await updateCompanyDefaults(client, tenantId, companyId, { defaultCurrency: "VND" });
      await applyChartTemplate(client, tenantId, companyId);
      const fy = await client.query("SELECT 1 FROM fiscal_year WHERE tenant_id=$1 AND company_id=$2 AND name='2026'", [tenantId, companyId]);
      if (fy.rows.length === 0) {
        await createFiscalYear(client, tenantId, { companyId, name: "2026", startDate: "2026-01-01", endDate: "2026-12-31" });
      }
    }

    await createAccountingDimension(client, tenantId, { name: "project", label: "Dự án" });
    for (const companyId of companyIds.values()) {
      if ((await listCostCenters(client, tenantId, companyId)).length === 0) {
        const root = await createCostCenter(client, tenantId, { companyId, code: "CC-ROOT", name: "Toàn công ty", isGroup: true });
        await createCostCenter(client, tenantId, { companyId, code: "CC-SALES", name: "Kinh doanh", parentId: root.id });
        await createCostCenter(client, tenantId, { companyId, code: "CC-ADMIN", name: "Quản lý", parentId: root.id });
      }
    }

    // Danh mục bán/mua mẫu dev (M4): khách/NCC/hàng/bảng giá/mẫu thuế VAT 10%.
    await createUom(client, tenantId, { name: "Cái" });
    await createItemGroup(client, tenantId, { name: "Hàng hóa" });
    await createItem(client, tenantId, { itemCode: "SP-001", name: "Nước suối 500ml", itemGroup: "Hàng hóa", stockUom: "Cái" });
    await createItem(client, tenantId, { itemCode: "SP-002", name: "Trà xanh 350ml", itemGroup: "Hàng hóa", stockUom: "Cái" });
    await createPriceList(client, tenantId, { name: "Giá bán lẻ", currency: "VND", selling: true });
    const existingPrices = await client.query(
      "SELECT 1 FROM item_price WHERE tenant_id=$1 AND item_code='SP-001'", [tenantId]);
    if (existingPrices.rows.length === 0) {
      await createItemPrice(client, tenantId, { itemCode: "SP-001", priceList: "Giá bán lẻ", rate: "5000", validFrom: "2026-01-01" });
      await createItemPrice(client, tenantId, { itemCode: "SP-002", priceList: "Giá bán lẻ", rate: "8000", validFrom: "2026-01-01" });
    }
    await createCustomer(client, tenantId, { name: "Công ty ABC", taxId: "0312345678", creditLimit: "500000000", defaultPriceList: "Giá bán lẻ" });
    await createCustomer(client, tenantId, { name: "Công ty E2E Thanh Toán" });
    // Tài khoản ngân hàng mẫu dev (M5-T07) gắn TK 1120 của công ty thương mại.
    const ctmId = companyIds.get("CTM") ?? "";
    const bankGl = (await listAccounts(client, tenantId, ctmId))
      .find((a) => a.accountNumber === "1120");
    await createBankAccount(client, tenantId, {
      companyId: ctmId, bankName: "Ngân hàng Mẫu",
      accountName: "Tài khoản thanh toán", accountNumber: "0123456789",
      currency: "VND", ...(bankGl ? { glAccountId: bankGl.id } : {}),
    });
    await createSupplier(client, tenantId, { name: "Nhà cung cấp XYZ", taxId: "0309876543" });
    // Kho mẫu dev (M6): cây kho cho từng công ty, idempotent theo code.
    for (const companyId of companyIds.values()) {
      const existingWh = await listWarehouses(client, tenantId, companyId);
      if (!existingWh.some((w) => w.code === "KHO-CHINH")) {
        const root = existingWh.find((w) => w.code === "ALL")
          ?? await createWarehouse(client, tenantId, {
            companyId, name: "Tất cả kho", code: "ALL", isGroup: true });
        await createWarehouse(client, tenantId, {
          companyId, name: "Kho chính", code: "KHO-CHINH", parentId: root.id });
        await createWarehouse(client, tenantId, {
          companyId, name: "Kho phụ", code: "KHO-PHU", parentId: root.id });
      }
    }
    await createTaxTemplate(client, tenantId, {
      name: "VAT 10%", kind: "SELLING", isDefault: true,
      rows: [{ chargeType: "ON_NET_TOTAL", rate: "10", accountHead: "3330", description: "Thuế GTGT 10%" }],
    });

    // Chứng từ mẫu dev để UI động có dữ liệu thật (chỉ seed dev/test).
    const admin = await client.query<{ id: string }>(
      "SELECT id FROM app_user WHERE tenant_id = $1 AND email = 'admin@mau.local'",
      [tenantId],
    );
    const existingTasks = await client.query<{ n: string }>(
      "SELECT count(*) AS n FROM document WHERE tenant_id = $1 AND doctype = 'Task'",
      [tenantId],
    );
    if (Number(existingTasks.rows[0]?.n ?? "0") === 0 && admin.rows[0]) {
      const samples: Record<string, unknown>[] = [
        { title: "Rà soát công nợ cuối tháng", status: "Đang làm", priority: "Cao", company: "Công ty Thương mại Mẫu", site: "Chi nhánh Hà Nội", budget: "15000000" },
        { title: "Kiểm kê kho quý", status: "Mở", priority: "Trung bình", company: "Công ty Thương mại Mẫu", site: "Chi nhánh TP. Hồ Chí Minh", budget: "8000000" },
        { title: "Đào tạo nhân viên mới", status: "Hoàn thành", priority: "Thấp", company: "Công ty Sản xuất Mẫu", site: "Nhà máy Bình Dương", budget: "5000000" },
      ];
      for (const data of samples) {
        await createDocument(client, tenantId, taskDef, data, admin.rows[0].id);
      }
    }

    // Tài sản mẫu dev (M8): nhóm + 1 tài sản đã ghi sổ kèm lịch khấu hao.
    registerAssetHooks();
    const existingAssets = await client.query<{ n: string }>(
      "SELECT count(*) AS n FROM document WHERE tenant_id=$1 AND doctype='Asset'",
      [tenantId],
    );
    if (Number(existingAssets.rows[0]?.n ?? "0") === 0 && admin.rows[0]) {
      const cat = await createDocument(client, tenantId, assetCategoryDef, {
        category_name: "Máy móc thiết bị", useful_life_months: 36,
        depreciation_method: "STRAIGHT_LINE",
      }, admin.rows[0].id);
      await submitDocument(client, tenantId, assetCategoryDef, cat.id);
      const asset = await createDocument(client, tenantId, assetDef, {
        asset_name: "Máy đóng gói tự động", company: "Công ty Thương mại Mẫu",
        asset_category: "Máy móc thiết bị", supplier: "Nhà cung cấp XYZ",
        purchase_date: "2026-01-01", available_for_use_date: "2026-01-01",
        gross_purchase_amount: "12000000", salvage_value: "1200000",
        useful_life_months: 36, depreciation_method: "STRAIGHT_LINE",
        location: "Chi nhánh Hà Nội", custodian: "Kế toán trưởng",
      }, admin.rows[0].id);
      await submitDocument(client, tenantId, assetDef, asset.id);
    }
  });

  return { tenantId };
}
