import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "./migrate.js";
import {
  applyTaxTemplate, createItemTax, createTaxTemplate, createWithholdingCategory,
  listItemTaxes, listTaxTemplates,
} from "./tax-templates.js";
import { withTenant } from "./tenant.js";

describe("M4-T02 Tax template + Item Tax + withholding", () => {
  let db: TestDatabase; let tenantId = ""; let otherTenant = "";
  beforeAll(async () => {
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('T'),('T2') RETURNING id");
    tenantId = t.rows[0]?.id ?? ""; otherTenant = t.rows[1]?.id ?? "";
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("chọn template tự điền dòng thuế và tính đúng T-TAX-1", async () => {
    const result = await withTenant(db.pool, tenantId, async (c) => {
      const tpl = await createTaxTemplate(c, tenantId, {
        name: "VAT 10% + phụ thu", kind: "SELLING",
        rows: [
          { chargeType: "ON_NET_TOTAL", rate: "10", accountHead: "3330", description: "VAT" },
          { chargeType: "ON_PREVIOUS_ROW_TOTAL", rate: "5", rowId: 1, accountHead: "3330" },
          { chargeType: "ON_PREVIOUS_ROW_AMOUNT", rate: "2", rowId: 1, accountHead: "3330" },
        ],
      });
      return applyTaxTemplate(c, tenantId, tpl.id, [
        { qty: "2", rate: "100.00" }, { qty: "1", rate: "50.50" },
      ]);
    });
    expect(result.taxRows).toHaveLength(3);
    expect(result.calculation.grandTotal).toBe("289.83");
    expect(result.calculation.taxes.map((t) => t.accountHead)).toEqual(["3330", "3330", "3330"]);
  });

  it("item tax + withholding cấu hình, RLS chéo tenant", async () => {
    await withTenant(db.pool, tenantId, async (c) => {
      await createItemTax(c, tenantId, { itemCode: "SP-001", accountHead: "3330", rate: "8" });
      await createWithholdingCategory(c, tenantId, {
        name: "Khấu trừ TNCN 10%", rate: "10", accountHead: "3330", threshold: "2000000",
      });
    });
    const mine = await withTenant(db.pool, tenantId, (c) => listItemTaxes(c, tenantId, "SP-001"));
    expect(mine[0]?.rate).toBe("8.0000");
    const other = await withTenant(db.pool, otherTenant, async (c) => ({
      templates: await listTaxTemplates(c, otherTenant),
      itemTaxes: await listItemTaxes(c, otherTenant, "SP-001"),
    }));
    expect(other.templates).toHaveLength(0);
    expect(other.itemTaxes).toHaveLength(0);
  });
});
