import { randomUUID } from "node:crypto";
import { evaluate, KernelError } from "@hass/core";
import { addAttachment, getDocument, withTenant } from "@hass/db";
import type { DocTypeDef } from "@hass/meta";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import type { AuthContext } from "./app.js";
import { ApiError } from "./errors.js";
import type { ObjectStorage } from "./storage.js";

/** Đính kèm thật M10-X4: upload nội dung vào object storage, download kiểm quyền. */
const ALLOWED_TYPES = new Set([
  "application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp",
  "text/plain", "text/csv", "application/zip",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/msword", "application/vnd.ms-excel",
]);

interface Deps {
  pool?: Pool;
  doctypes: DocTypeDef[];
  storage: ObjectStorage;
  maxBytes: number;
  requireAuth: (request: FastifyRequest) => Promise<void>;
}

function authOf(request: FastifyRequest): AuthContext {
  if (!request.auth) throw new ApiError("UNAUTHORIZED", "Thiếu token xác thực");
  return request.auth;
}
function poolOf(deps: Deps): Pool {
  if (!deps.pool) throw new ApiError("INTERNAL", "API chưa cấu hình database");
  return deps.pool;
}

export function registerAttachmentRoutes(app: FastifyInstance, deps: Deps): void {
  const pre = { preHandler: deps.requireAuth };
  const defOf = (name: string): DocTypeDef => {
    const def = deps.doctypes.find((d) => d.name === name);
    if (!def) throw new ApiError("NOT_FOUND", `DocType không tồn tại: ${name}`);
    return def;
  };
  const guard = async (auth: AuthContext, def: DocTypeDef, docId: string,
    action: "read" | "write") => {
    const doc = await withTenant(poolOf(deps), auth.tenantId,
      (client) => getDocument(client, auth.tenantId, docId))
      .catch((err: unknown) => {
        if (err instanceof KernelError) throw new ApiError("NOT_FOUND", err.message);
        throw err;
      });
    // Chứng từ thuộc tenant khác: RLS không thấy → NOT_FOUND, không lộ tồn tại.
    const result = evaluate(
      { id: auth.userId, roles: auth.roles, userPermissions: auth.userPermissions },
      def, { docstatus: doc.docstatus, ownerId: doc.ownerId, data: doc.data }, action);
    if (!result.allowed) {
      throw new ApiError("FORBIDDEN", result.reason ?? "Không có quyền với chứng từ này");
    }
    return doc;
  };

  app.post("/api/:doctype/:id/attachments", pre, async (request, reply) => {
    const auth = authOf(request);
    const { doctype, id } = request.params as { doctype: string; id: string };
    const def = defOf(doctype);
    const body = z.object({
      fileName: z.string().min(1).max(255),
      contentType: z.string().min(1),
      contentBase64: z.string().min(1),
    }).parse(request.body);
    if (!ALLOWED_TYPES.has(body.contentType)) {
      throw new ApiError("VALIDATION", `Loại tệp không được phép đính kèm: ${body.contentType}`,
        { contentType: "Chỉ nhận PDF/ảnh/text/csv/zip/office" });
    }
    const data = Buffer.from(body.contentBase64, "base64");
    if (data.length === 0 || data.length > deps.maxBytes) {
      throw new ApiError("VALIDATION",
        `Tệp đính kèm phải từ 1 byte tới ${deps.maxBytes} byte`,
        { contentBase64: `Kích thước ${data.length} byte vượt giới hạn` });
    }
    await guard(auth, def, id, "write");
    const safeName = body.fileName.replace(/[^\w.\- ]+/g, "_");
    const storageKey = `${auth.tenantId}/${id}/${randomUUID()}-${safeName}`;
    await deps.storage.put(storageKey, data, body.contentType);
    try {
      const attachmentId = await withTenant(poolOf(deps), auth.tenantId, (client) =>
        addAttachment(client, auth.tenantId, { doctype: def.name, documentId: id }, {
          fileName: body.fileName, contentType: body.contentType,
          sizeBytes: data.length, storageKey, uploadedBy: auth.userId,
        }));
      return reply.status(201).send({ ok: true,
        data: { id: attachmentId, sizeBytes: data.length }, meta: {} });
    } catch (err) {
      await deps.storage.delete(storageKey).catch(() => undefined);
      throw err;
    }
  });

  app.get("/api/:doctype/:id/attachments/:attachmentId/download", pre,
    async (request, reply) => {
      const auth = authOf(request);
      const { doctype, id, attachmentId } = request.params as
        { doctype: string; id: string; attachmentId: string };
      const def = defOf(doctype);
      await guard(auth, def, id, "read");
      const row = await withTenant(poolOf(deps), auth.tenantId, async (client) => {
        const r = await client.query<{
          file_name: string; content_type: string; storage_key: string;
        }>(`SELECT file_name, content_type, storage_key FROM document_attachment
            WHERE tenant_id = $1 AND document_id = $2 AND id = $3`,
          [auth.tenantId, id, attachmentId]);
        return r.rows[0] ?? null;
      });
      if (!row) throw new ApiError("NOT_FOUND", "Tệp đính kèm không tồn tại");
      const data = await deps.storage.get(row.storage_key);
      if (!data) throw new ApiError("NOT_FOUND", "Nội dung tệp đính kèm không còn trong kho lưu trữ");
      return reply
        .header("content-type", row.content_type)
        .header("content-disposition",
          `attachment; filename="${row.file_name.replace(/"/g, "")}"`)
        .header("x-content-type-options", "nosniff")
        .send(data);
    });
}
