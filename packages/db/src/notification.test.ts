import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addComment, assignDocument } from "./collab.js";
import { migrate } from "./migrate.js";
import {
  listEmailQueue, listNotifications, markAllNotificationsRead,
  markNotificationRead, processEmailQueue, unreadNotificationCount,
} from "./notification.js";
import { withTenant } from "./tenant.js";

describe("M10-T02 notification + email queue", () => {
  let db: TestDatabase;
  let tenantId = "";
  let otherTenantId = "";
  let userA = "";
  let userB = "";
  let docId = "";

  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
    for (const name of ["TNOTI-A", "TNOTI-B"]) {
      const t = await db.pool.query<{ id: string }>(
        "INSERT INTO tenant (name) VALUES ($1) RETURNING id", [name]);
      if (name.endsWith("A")) tenantId = t.rows[0]?.id ?? "";
      else otherTenantId = t.rows[0]?.id ?? "";
    }
    await withTenant(db.pool, tenantId, async (c) => {
      const a = await c.query<{ id: string }>(
        `INSERT INTO app_user (tenant_id, email, display_name, role)
         VALUES ($1, 'a@noti.local', 'Người A', 'Sales User') RETURNING id`, [tenantId]);
      const b = await c.query<{ id: string }>(
        `INSERT INTO app_user (tenant_id, email, display_name, role)
         VALUES ($1, 'b@noti.local', 'Người B', 'Accountant') RETURNING id`, [tenantId]);
      userA = a.rows[0]?.id ?? "";
      userB = b.rows[0]?.id ?? "";
      const doc = await c.query<{ id: string }>(
        `INSERT INTO document (tenant_id, doctype, name, owner_id, data)
         VALUES ($1, 'Task', 'TASK-0001', $2, '{"title":"Việc mẫu"}') RETURNING id`,
        [tenantId, userA]);
      docId = doc.rows[0]?.id ?? "";
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("assignment sinh notification + email queue cho người được giao", async () => {
    await withTenant(db.pool, tenantId, (c) =>
      assignDocument(c, tenantId, { doctype: "Task", documentId: docId }, userB, userA));
    const list = await withTenant(db.pool, tenantId, (c) =>
      listNotifications(c, tenantId, userB));
    expect(list).toHaveLength(1);
    expect(list[0]?.type).toBe("assignment");
    expect(list[0]?.title).toContain("TASK-0001");
    expect(list[0]?.readAt).toBeNull();
    const emails = await withTenant(db.pool, tenantId, (c) => listEmailQueue(c, tenantId));
    expect(emails).toHaveLength(1);
    expect(emails[0]).toMatchObject({ toEmail: "b@noti.local", status: "queued" });
    // Tự giao cho mình không sinh notification.
    await withTenant(db.pool, tenantId, (c) =>
      assignDocument(c, tenantId, { doctype: "Task", documentId: docId }, userA, userA));
    expect(await withTenant(db.pool, tenantId, (c) =>
      unreadNotificationCount(c, tenantId, userA))).toBe(0);
  });

  it("mention @email trong bình luận sinh notification, trừ tác giả", async () => {
    await withTenant(db.pool, tenantId, (c) =>
      addComment(c, tenantId, { doctype: "Task", documentId: docId }, userA,
        "Nhờ @b@noti.local kiểm tra, cc @a@noti.local và @khong-co@noti.local"));
    const list = await withTenant(db.pool, tenantId, (c) =>
      listNotifications(c, tenantId, userB, { unreadOnly: true }));
    expect(list.map((n) => n.type)).toContain("mention");
    expect(await withTenant(db.pool, tenantId, (c) =>
      unreadNotificationCount(c, tenantId, userA))).toBe(0);
  });

  it("đánh dấu đã đọc từng cái / tất cả, RLS chéo tenant", async () => {
    const before = await withTenant(db.pool, tenantId, (c) =>
      unreadNotificationCount(c, tenantId, userB));
    expect(before).toBe(2);
    const list = await withTenant(db.pool, tenantId, (c) =>
      listNotifications(c, tenantId, userB));
    const first = list[0];
    expect(first).toBeTruthy();
    if (!first) return;
    expect(await withTenant(db.pool, tenantId, (c) =>
      markNotificationRead(c, tenantId, userB, first.id))).toBe(true);
    // Người khác không đánh dấu được notification của B.
    expect(await withTenant(db.pool, tenantId, (c) =>
      markNotificationRead(c, tenantId, userA, first.id))).toBe(false);
    expect(await withTenant(db.pool, tenantId, (c) =>
      markAllNotificationsRead(c, tenantId, userB))).toBe(1);
    expect(await withTenant(db.pool, tenantId, (c) =>
      unreadNotificationCount(c, tenantId, userB))).toBe(0);
    const seenByOther = await withTenant(db.pool, otherTenantId, async (c) => {
      const r = await c.query("SELECT id FROM notification WHERE tenant_id = $1", [tenantId]);
      return r.rows.length;
    });
    expect(seenByOther).toBe(0);
  });

  it("email queue: chưa cấu hình SMTP giữ queued; có sender thì gửi/đánh dấu", async () => {
    const noSmtp = await processEmailQueue(db.pool, tenantId, null);
    expect(noSmtp.configured).toBe(false);
    expect(noSmtp.sent).toBe(0);
    expect(noSmtp.queued).toBeGreaterThan(0);
    const sentTo: string[] = [];
    const result = await processEmailQueue(db.pool, tenantId, async (mail) => {
      sentTo.push(mail.toEmail);
    });
    expect(result.configured).toBe(true);
    expect(result.sent).toBe(sentTo.length);
    expect(sentTo).toContain("b@noti.local");
    const emails = await withTenant(db.pool, tenantId, (c) => listEmailQueue(c, tenantId));
    expect(emails.every((e) => e.status === "sent")).toBe(true);
  });
});
