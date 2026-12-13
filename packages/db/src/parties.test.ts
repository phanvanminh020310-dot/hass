import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "./migrate.js";
import {
  createAddress, createContact, createCustomer, createSupplier,
  getCustomer, listAddresses, listContacts, listCustomers, listSuppliers,
} from "./parties.js";
import { withTenant } from "./tenant.js";

describe("M4-T04 Customer/Supplier/Address/Contact", () => {
  let db: TestDatabase; let tenantId = ""; let otherTenant = "";
  beforeAll(async () => {
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('T'),('T2') RETURNING id");
    tenantId = t.rows[0]?.id ?? ""; otherTenant = t.rows[1]?.id ?? "";
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("CRUD đối tác + địa chỉ/liên hệ, hạn mức tín dụng, RLS", async () => {
    await withTenant(db.pool, tenantId, async (c) => {
      await createCustomer(c, tenantId, {
        name: "Công ty ABC", taxId: "0312345678", customerGroup: "Doanh nghiệp",
        creditLimit: "500000000", defaultPriceList: "Giá bán lẻ", paymentTerms: "Net 30",
      });
      await createSupplier(c, tenantId, { name: "Nhà cung cấp XYZ", taxId: "0309876543" });
      await createAddress(c, tenantId, {
        partyType: "Customer", partyName: "Công ty ABC", title: "Trụ sở",
        addressLine: "123 Lê Lợi", city: "TP. Hồ Chí Minh", isPrimary: true,
      });
      await createContact(c, tenantId, {
        partyType: "Customer", partyName: "Công ty ABC",
        name: "Nguyễn Văn A", email: "a@abc.vn", phone: "0901234567", isPrimary: true,
      });
    });
    const r = await withTenant(db.pool, tenantId, async (c) => ({
      customer: await getCustomer(c, tenantId, "Công ty ABC"),
      customers: await listCustomers(c, tenantId),
      suppliers: await listSuppliers(c, tenantId),
      addresses: await listAddresses(c, tenantId, "Customer", "Công ty ABC"),
      contacts: await listContacts(c, tenantId, "Customer", "Công ty ABC"),
    }));
    expect(r.customer?.creditLimit).toBe("500000000.0000");
    expect(r.customers).toHaveLength(1);
    expect(r.suppliers[0]?.name).toBe("Nhà cung cấp XYZ");
    expect(r.addresses[0]?.city).toBe("TP. Hồ Chí Minh");
    expect(r.contacts[0]?.email).toBe("a@abc.vn");
    const other = await withTenant(db.pool, otherTenant, (c) => listCustomers(c, otherTenant));
    expect(other).toHaveLength(0);
  });
});
