import { evaluate } from "@hass/core";
import {
  assignDocument, getDocument, listEmailQueue, listNotifications,
  markAllNotificationsRead, markNotificationRead, processEmailQueue,
  unreadNotificationCount, withTenant,
} from "@hass/db";
import type { DocTypeDef } from "@hass/meta";
import { z } from "zod";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import type { AuthContext } from "./app.js";
import { ApiError } from "./errors.js";

interface Deps {
  pool?: Pool;
  doctypes: DocTypeDef[];
  requireAuth: (request: FastifyRequest) => Promise<void>;
}

function poolOf(deps: Deps): Pool {
  if (!deps.pool) throw new ApiError("INTERNAL", "API chưa cấu hình database");
  return deps.pool;
}
function authOf(request: FastifyRequest): AuthContext {
  if (!request.auth) throw new ApiError("UNAUTHORIZED", "Thiếu token xác thực");
  return request.auth;
}

/** Notification in-app + email queue (M10-T02). Chỉ thấy của chính mình. */
export function registerNotificationRoutes(app: FastifyInstance, deps: Deps): void {
  const pre = { preHandler: deps.requireAuth };

  app.get("/api/notifications", pre, async (request) => {
    const auth = authOf(request);
    const q = request.query as Record<string, string | undefined>;
    const data = await withTenant(poolOf(deps), auth.tenantId, async (client) => {
      const items = await listNotifications(client, auth.tenantId, auth.userId, {
        unreadOnly: q["unread"] === "1",
        limit: Math.min(Number(q["limit"] ?? 50) || 50, 200),
      });
      const unreadCount = await unreadNotificationCount(client, auth.tenantId, auth.userId);
      return { items, unreadCount };
    });
    return { ok: true, data, meta: {} };
  });

  app.get("/api/notifications/unread-count", pre, async (request) => {
    const auth = authOf(request);
    const unreadCount = await withTenant(poolOf(deps), auth.tenantId, (client) =>
      unreadNotificationCount(client, auth.tenantId, auth.userId));
    return { ok: true, data: { unreadCount }, meta: {} };
  });

  app.post("/api/notifications/read-all", pre, async (request) => {
    const auth = authOf(request);
    const marked = await withTenant(poolOf(deps), auth.tenantId, (client) =>
      markAllNotificationsRead(client, auth.tenantId, auth.userId));
    return { ok: true, data: { marked }, meta: {} };
  });

  app.post("/api/notifications/:id/read", pre, async (request) => {
    const auth = authOf(request);
    const { id } = request.params as { id: string };
    const marked = await withTenant(poolOf(deps), auth.tenantId, (client) =>
      markNotificationRead(client, auth.tenantId, auth.userId, id));
    return { ok: true, data: { marked }, meta: {} };
  });

  // Giao việc trên chứng từ → notification cho người được giao (M10-T02).
  app.post("/api/:doctype/:id/assign", pre, async (request) => {
    const auth = authOf(request);
    const { doctype, id } = request.params as { doctype: string; id: string };
    const def = deps.doctypes.find((d) => d.name === doctype);
    if (!def) throw new ApiError("NOT_FOUND", `DocType không tồn tại: ${doctype}`);
    const body = z.object({ assigneeId: z.string().min(1) }).parse(request.body);
    await withTenant(poolOf(deps), auth.tenantId, async (client) => {
      const doc = await getDocument(client, auth.tenantId, id);
      const perm = evaluate(
        { id: auth.userId, roles: auth.roles, userPermissions: auth.userPermissions },
        def, { docstatus: doc.docstatus, ownerId: doc.ownerId, data: doc.data }, "write");
      if (!perm.allowed) throw new ApiError("FORBIDDEN", perm.reason);
      const assignee = await client.query(
        "SELECT id FROM app_user WHERE tenant_id = $1 AND id::text = $2 AND NOT disabled",
        [auth.tenantId, body.assigneeId]);
      if (assignee.rows.length === 0) {
        throw new ApiError("VALIDATION", "Người được giao không tồn tại trong doanh nghiệp",
          { assigneeId: "Chọn người dùng thuộc tenant hiện tại" });
      }
      await assignDocument(client, auth.tenantId,
        { doctype: def.name, documentId: id }, body.assigneeId, auth.userId);
    });
    return { ok: true, data: { assigned: true }, meta: {} };
  });

  // Hàng đợi email: System Manager xem trạng thái; chưa SMTP thì giữ queued.
  app.get("/api/email-queue", pre, async (request) => {
    const auth = authOf(request);
    if (!auth.roles.includes("System Manager")) {
      throw new ApiError("FORBIDDEN", "Chỉ System Manager mới xem hàng đợi email");
    }
    const data = await withTenant(poolOf(deps), auth.tenantId, (client) =>
      listEmailQueue(client, auth.tenantId));
    return {
      ok: true, data,
      meta: { smtpConfigured: Boolean(process.env["SMTP_URL"]) },
    };
  });

  app.post("/api/email-queue/process", pre, async (request) => {
    const auth = authOf(request);
    if (!auth.roles.includes("System Manager")) {
      throw new ApiError("FORBIDDEN", "Chỉ System Manager mới xử lý hàng đợi email");
    }
    // Chưa tích hợp SMTP thật: không gửi, giữ queued (giới hạn ghi ở STATE.md).
    const data = await processEmailQueue(poolOf(deps), auth.tenantId, null);
    return { ok: true, data, meta: {} };
  });
}
