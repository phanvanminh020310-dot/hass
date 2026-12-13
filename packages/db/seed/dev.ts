import type { Pool } from "pg";
import { withTenant } from "../src/tenant.js";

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
    for (const [email, displayName, role] of users) {
      await client.query(
        "INSERT INTO app_user (tenant_id, email, display_name, role) VALUES ($1, $2, $3, $4) ON CONFLICT (tenant_id, email) DO NOTHING",
        [tenantId, email, displayName, role],
      );
    }
  });

  return { tenantId };
}
