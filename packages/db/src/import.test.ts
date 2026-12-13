import { hashDocType, metadataChanged, type DocTypeDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dryRunImport, importDocuments } from "./import.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";

const perm = {
  role: "System Manager", permlevel: 0, read: true, write: true, create: true,
  delete: true, submit: true, cancel: true, amend: true, report: true,
  export: true, print: true, share: true, ifOwner: false,
};
const def: DocTypeDef = {
  name: "Import Doc", module: "Kernel", isSubmittable: false,
  namingRule: { kind: "series", pattern: "IMP-{#####}" },
  titleField: "title", sortField: "title", searchFields: ["title"],
  fields: [
    { fieldname: "title", label: "Tiêu đề", fieldtype: "Data", reqd: true },
    { fieldname: "amount", label: "Số tiền", fieldtype: "Currency" },
  ],
  permissions: [perm], controller: "ImportDocController",
};

describe("M1-X3 import dry-run + versioning metadata", () => {
  let db: TestDatabase;
  let tenantId = "";

  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
    const r = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('Tenant Import') RETURNING id",
    );
    tenantId = r.rows[0]?.id ?? "";
  }, 180_000);

  afterAll(async () => {
    await db.stop();
  });

  it("dry-run báo lỗi từng dòng, không ghi; import thật chỉ tạo dòng đúng", async () => {
    const rows = [
      { title: "Dòng 1", amount: "100.00" },
      { amount: "200.00" },
      { title: "Dòng 3", amount: 300 },
      { title: "Dòng 4" },
    ];
    const dry = dryRunImport(def, rows);
    expect(dry.total).toBe(4);
    expect(dry.valid).toBe(2);
    expect(dry.errors.map((e) => e.row)).toEqual([2, 3]);

    const before = await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ n: string }>(
        "SELECT count(*) AS n FROM document WHERE tenant_id = $1", [tenantId]);
      return Number(r.rows[0]?.n ?? "0");
    });
    expect(before).toBe(0);

    const result = await withTenant(db.pool, tenantId, (c) =>
      importDocuments(c, tenantId, def, rows, "user-1"));
    expect(result.created).toHaveLength(2);
    expect(result.created.map((d) => d.data["title"])).toEqual(["Dòng 1", "Dòng 4"]);
  });

  it("hash metadata ổn định và đổi khi def đổi", () => {
    expect(hashDocType(def)).toBe(hashDocType({ ...def }));
    const changed: DocTypeDef = {
      ...def,
      fields: [...def.fields, { fieldname: "extra", label: "Thêm", fieldtype: "Data" }],
    };
    expect(metadataChanged(def, changed)).toBe(true);
    expect(metadataChanged(def, def)).toBe(false);
  });
});
