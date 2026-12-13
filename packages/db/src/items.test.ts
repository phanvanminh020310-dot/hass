import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  convertQty, createItem, createItemGroup, createItemPrice, createPriceList,
  createUom, createUomConversion, getItemPrice, listItems,
} from "./items.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";

describe("M4-T03 Item/UoM/Price List", () => {
  let db: TestDatabase; let tenantId = "";
  beforeAll(async () => {
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('T') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      await createUom(c, tenantId, { name: "Cái" });
      await createUom(c, tenantId, { name: "Thùng" });
      await createUomConversion(c, tenantId, { fromUom: "Thùng", toUom: "Cái", factor: "24" });
      const group = await createItemGroup(c, tenantId, { name: "Hàng hóa" });
      await createItemGroup(c, tenantId, { name: "Đồ uống", parentId: group.id });
      await createItem(c, tenantId, { itemCode: "SP-001", name: "Nước suối 500ml", stockUom: "Cái", itemGroup: "Đồ uống" });
      await createPriceList(c, tenantId, { name: "Giá bán lẻ", currency: "VND", selling: true });
      await createItemPrice(c, tenantId, { itemCode: "SP-001", priceList: "Giá bán lẻ", rate: "5000", validFrom: "2026-01-01", validUpto: "2026-06-30" });
      await createItemPrice(c, tenantId, { itemCode: "SP-001", priceList: "Giá bán lẻ", rate: "5500", validFrom: "2026-07-01" });
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("chuyển đổi UoM chính xác Decimal cả hai chiều", async () => {
    const r = await withTenant(db.pool, tenantId, async (c) => ({
      a: await convertQty(c, tenantId, "2.5", "Thùng", "Cái"),
      b: await convertQty(c, tenantId, "60", "Cái", "Thùng"),
      same: await convertQty(c, tenantId, "7", "Cái", "Cái"),
    }));
    expect(r.a).toBe("60");
    expect(r.b).toBe("2.5");
    expect(r.same).toBe("7");
  });

  it("giá theo price list + ngày hiệu lực; item group cây ltree", async () => {
    const r = await withTenant(db.pool, tenantId, async (c) => ({
      before: await getItemPrice(c, tenantId, "SP-001", "Giá bán lẻ", "2026-03-01"),
      after: await getItemPrice(c, tenantId, "SP-001", "Giá bán lẻ", "2026-09-01"),
      none: await getItemPrice(c, tenantId, "SP-001", "Giá bán lẻ", "2025-12-01"),
      items: await listItems(c, tenantId),
    }));
    expect(r.before).toBe("5000.0000");
    expect(r.after).toBe("5500.0000");
    expect(r.none).toBeNull();
    expect(r.items[0]?.itemGroup).toBe("Đồ uống");
  });
});
