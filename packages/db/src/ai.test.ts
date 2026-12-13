import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { summarizeDocument } from "./ai.js";
import { queryDocuments } from "./list-query.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";
import { taskDef } from "@hass/meta";

describe("M10-T04 AI tóm tắt chứng từ chỉ đọc", () => {
  let db: TestDatabase;
  let tenantId = "";
  let docId = "";

  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('TAI') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const doc = await c.query<{ id: string }>(
        `INSERT INTO document (tenant_id, doctype, name, docstatus, owner_id, data)
         VALUES ($1, 'Task', 'TASK-0001', 1, 'user-1', $2) RETURNING id`,
        [tenantId, JSON.stringify({
          title: "Kiểm kê kho cuối năm", status: "Đang làm", priority: "Cao",
          company: "Công ty Thương mại Mẫu", due_date: "2026-12-31",
          budget: "5000000",
        })]);
      docId = doc.rows[0]?.id ?? "";
      await c.query(
        `INSERT INTO document_child (tenant_id, parent_id, fieldname, idx, data)
         VALUES ($1, $2, 'items', 0, '{"description":"Đếm hàng","qty":"10","amount":"1000000"}'),
                ($1, $2, 'items', 1, '{"description":"Đối chiếu","qty":"1","amount":"500000"}')`,
        [tenantId, docId]);
      await c.query(
        `INSERT INTO document_comment (tenant_id, doctype, document_id, author_id, body)
         VALUES ($1, 'Task', $2, 'user-2', 'Đã bắt đầu đếm')`, [tenantId, docId]);
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("tóm tắt từ dữ liệu thật, không mutation (version/audit/outbox không đổi)", async () => {
    const snapshot = async () => withTenant(db.pool, tenantId, async (c) => {
      const doc = await c.query<{ version: number; data: unknown; updated_at: Date }>(
        "SELECT version, data, updated_at FROM document WHERE id = $1", [docId]);
      const counts = await c.query<{ audit: string; outbox: string; comments: string }>(
        `SELECT (SELECT count(*) FROM audit_log WHERE tenant_id = $1) AS audit,
                (SELECT count(*) FROM outbox WHERE tenant_id = $1) AS outbox,
                (SELECT count(*) FROM document_comment WHERE tenant_id = $1) AS comments`,
        [tenantId]);
      return { doc: doc.rows[0], counts: counts.rows[0] };
    });
    const before = await snapshot();
    const summary = await withTenant(db.pool, tenantId, (c) =>
      summarizeDocument(c, tenantId,
        { id: "user-1", roles: ["Sales User"], userPermissions: [] },
        taskDef, docId));
    const after = await snapshot();
    expect(after).toEqual(before);

    expect(summary.name).toBe("TASK-0001");
    expect(summary.docstatusLabel).toBe("Đã ghi sổ");
    const text = summary.lines.join("\n");
    expect(text).toContain("Kiểm kê kho cuối năm");
    expect(text).toContain("Đang làm");
    expect(text).toContain("5.000.000");
    expect(summary.children).toContainEqual({ fieldname: "items", rows: 2 });
    expect(summary.comments).toBe(1);
  });

  it("filter số tiền so sánh numeric, không so chuỗi", async () => {
    await withTenant(db.pool, tenantId, async (c) => {
      await c.query(
        `INSERT INTO document (tenant_id, doctype, name, owner_id, data) VALUES
         ($1, 'Task', 'TASK-0002', 'user-1', '{"title":"Nhỏ","budget":"9000000"}'),
         ($1, 'Task', 'TASK-0003', 'user-1', '{"title":"Lớn","budget":"20000000"}')`,
        [tenantId]);
    });
    const page = await withTenant(db.pool, tenantId, (c) =>
      queryDocuments(c, tenantId, "Task", {
        filters: [{ field: "budget", op: "gt", value: "10000000" }],
      }));
    expect(page.rows.map((r) => r.name)).toEqual(["TASK-0003"]);
  });

  it("ngoài quyền đọc bị chặn, không lộ nội dung", async () => {
    await expect(withTenant(db.pool, tenantId, (c) =>
      summarizeDocument(c, tenantId,
        { id: "ke-toan", roles: ["Vai trò lạ"], userPermissions: [] },
        taskDef, docId))).rejects.toThrow(/quyền/);
    await expect(withTenant(db.pool, tenantId, (c) =>
      summarizeDocument(c, tenantId,
        { id: "user-1", roles: ["Sales User"],
          userPermissions: [{ fieldname: "company", allowedValues: ["Công ty Khác"] }] },
        taskDef, docId))).rejects.toThrow(/phạm vi|quyền/);
  });
});
