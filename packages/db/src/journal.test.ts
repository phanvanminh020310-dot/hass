import { journalEntryDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate } from "./accounts.js";
import { syncChildren } from "./child.js";
import { listGLEntries } from "./gl.js";
import { registerJournalEntryHooks } from "./journal.js";
import { cancelDocument, createDocument, saveDocument, submitDocument } from "./lifecycle.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";
import "./period.js";

describe("M3-T06 Journal Entry controller", () => {
  let db: TestDatabase; let tenantId = ""; let companyId = ""; let userId = "";
  beforeAll(async () => {
    registerJournalEntryHooks();
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('T') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>("INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Công ty A','CTA') RETURNING id", [tenantId]);
      companyId = r.rows[0]?.id ?? "";
      await applyChartTemplate(c, tenantId, companyId);
      const u = await c.query<{ id: string }>(
        "INSERT INTO app_user (tenant_id,email,display_name,role) VALUES ($1,'kt@x.local','Kế toán','Accountant') RETURNING id", [tenantId]);
      userId = u.rows[0]?.id ?? "";
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  async function makeJE(lines: Record<string, unknown>[], extra: Record<string, unknown> = {}) {
    return withTenant(db.pool, tenantId, async (c) => {
      const doc = await createDocument(c, tenantId, journalEntryDef,
        { company: "Công ty A", posting_date: "2026-03-10", voucher_type: "Journal Entry", ...extra }, userId);
      await syncChildren(c, tenantId, doc.id, "accounts", lines.map((data) => ({ data })));
      return doc;
    });
  }

  it("submit sinh GL đúng + server tính tổng; cancel đảo về 0", async () => {
    const doc = await makeJE([
      { account: "1110", debit: "2000000", credit: "0" },
      { account: "5110", debit: "0", credit: "2000000" },
    ]);
    expect(doc.name).toMatch(/^JE-\d{4}-\d{5}$/);
    const submitted = await withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, journalEntryDef, doc.id));
    expect(submitted.docstatus).toBe(1);
    expect(submitted.data["total_debit"]).toBe("2000000");
    const gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { voucherType: "Journal Entry", voucherId: doc.name }));
    expect(gl).toHaveLength(2);
    expect(gl.reduce((s, e) => s + Number(e.debit), 0)).toBe(2000000);
    await withTenant(db.pool, tenantId, (c) => cancelDocument(c, tenantId, journalEntryDef, doc.id));
    const after = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { voucherType: "Journal Entry", voucherId: doc.name }));
    expect(after).toHaveLength(4);
    expect(after.reduce((s, e) => s + Number(e.debit) - Number(e.credit), 0)).toBe(0);
  });

  it("lệch Nợ/Có > 0.01 không submit được, không sinh GL", async () => {
    const doc = await makeJE([
      { account: "1110", debit: "1000", credit: "0" },
      { account: "5110", debit: "0", credit: "900" },
    ]);
    await expect(withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, journalEntryDef, doc.id))).rejects.toThrow(/lệch|UNBALANCED/);
    const gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { voucherType: "Journal Entry", voucherId: doc.name }));
    expect(gl).toEqual([]);
  });

  it("sửa chứng từ đã ghi sổ bị chặn; tài khoản không tồn tại bị chặn khi submit", async () => {
    const doc = await makeJE([
      { account: "9999", debit: "10", credit: "0" },
      { account: "5110", debit: "0", credit: "10" },
    ]);
    await expect(withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, journalEntryDef, doc.id))).rejects.toThrow(/không tồn tại/);
    const ok = await makeJE([
      { account: "1120", debit: "10", credit: "0" },
      { account: "5110", debit: "0", credit: "10" },
    ]);
    const submitted = await withTenant(db.pool, tenantId, (c) =>
      submitDocument(c, tenantId, journalEntryDef, ok.id));
    await expect(withTenant(db.pool, tenantId, (c) =>
      saveDocument(c, tenantId, journalEntryDef, ok.id, { remark: "sửa" }, submitted.version),
    )).rejects.toThrow();
  });
});

describe("A2 đối chiếu metadata Journal Entry ↔ cột gl_entry", () => {
  it("mọi field dòng bút toán có cột tương ứng trong gl_entry", async () => {
    const { journalEntryAccountDef } = await import("@hass/meta");
    const mapping: Record<string, string> = {
      account: "account_id", debit: "debit", credit: "credit",
      party_type: "party_type", party: "party_id", cost_center: "cost_center_id",
      remarks: "remarks", debit_in_account_currency: "debit_in_account_currency",
      credit_in_account_currency: "credit_in_account_currency", dimensions: "dimensions",
    };
    for (const field of journalEntryAccountDef.fields) {
      expect(mapping[field.fieldname], field.fieldname).toBeTruthy();
    }
  });
});
