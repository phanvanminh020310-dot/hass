import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate, withTenant } from "@hass/db";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { LocalDiskStorage } from "./storage.js";

interface Envelope<T> { ok: boolean; data: T; error?: { code: string } }

async function jwt(tenantId: string, userId: string): Promise<string> {
  return new SignJWT({ tenant_id: tenantId, role: "System Manager", roles: ["System Manager"] })
    .setProtectedHeader({ alg: "HS256" }).setSubject(userId)
    .setExpirationTime("1h").sign(new TextEncoder().encode("test-secret"));
}

describe("M10-X4 object storage đính kèm", () => {
  let db: TestDatabase;
  let tenantA = ""; let tenantB = ""; let docId = "";

  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
    for (const name of ["TATT-A", "TATT-B"]) {
      const r = await db.pool.query<{ id: string }>(
        "INSERT INTO tenant (name) VALUES ($1) RETURNING id", [name]);
      if (name.endsWith("A")) tenantA = r.rows[0]?.id ?? "";
      else tenantB = r.rows[0]?.id ?? "";
    }
    docId = await withTenant(db.pool, tenantA, async (c) => {
      const r = await c.query<{ id: string }>(
        `INSERT INTO document (tenant_id, doctype, name, owner_id, data)
         VALUES ($1, 'Task', 'TASK-ATT-1', 'user-a', '{"title":"Đính kèm"}') RETURNING id`,
        [tenantA]);
      return r.rows[0]?.id ?? "";
    });
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("upload → download khớp byte; tenant B không tải được; loại cấm/quá lớn bị chặn", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hass-att-"));
    const app = buildApp({ jwtSecret: "test-secret", pool: db.pool,
      storage: new LocalDiskStorage(dir), attachmentMaxBytes: 1024 });
    const headersA = { authorization: `Bearer ${await jwt(tenantA, "user-a")}` };
    const headersB = { authorization: `Bearer ${await jwt(tenantB, "user-b")}` };
    const content = Buffer.from("nội dung tệp đính kèm hass", "utf8");

    const up = await app.inject({ method: "POST", headers: headersA,
      url: `/api/Task/${docId}/attachments`,
      payload: { fileName: "ghi-chu.txt", contentType: "text/plain",
        contentBase64: content.toString("base64") } });
    expect(up.statusCode).toBe(201);
    const attId = (up.json() as Envelope<{ id: string; sizeBytes: number }>).data.id;
    expect((up.json() as Envelope<{ sizeBytes: number }>).data.sizeBytes).toBe(content.length);

    const down = await app.inject({ method: "GET", headers: headersA,
      url: `/api/Task/${docId}/attachments/${attId}/download` });
    expect(down.statusCode).toBe(200);
    expect(down.rawPayload.equals(content)).toBe(true);
    expect(down.headers["content-disposition"]).toContain("attachment");
    expect(down.headers["x-content-type-options"]).toBe("nosniff");

    const cross = await app.inject({ method: "GET", headers: headersB,
      url: `/api/Task/${docId}/attachments/${attId}/download` });
    expect([403, 404]).toContain(cross.statusCode);
    expect(cross.rawPayload.equals(content)).toBe(false);

    const badType = await app.inject({ method: "POST", headers: headersA,
      url: `/api/Task/${docId}/attachments`,
      payload: { fileName: "x.html", contentType: "text/html",
        contentBase64: Buffer.from("<script>1</script>").toString("base64") } });
    expect(badType.statusCode).toBe(422);

    const tooBig = await app.inject({ method: "POST", headers: headersA,
      url: `/api/Task/${docId}/attachments`,
      payload: { fileName: "big.txt", contentType: "text/plain",
        contentBase64: Buffer.alloc(2048, 97).toString("base64") } });
    expect(tooBig.statusCode).toBe(422);
    await app.close();
  });
});
