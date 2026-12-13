import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

const envelopeOk = z.object({
  ok: z.literal(true),
  data: z.unknown(),
  meta: z.record(z.unknown()),
});
const envelopeErr = z.object({
  ok: z.literal(false),
  error: z.object({
    code: z.string(),
    message: z.string(),
    fields: z.record(z.string()),
  }),
});

/** Tài liệu OpenAPI 3.1 sinh từ Zod schema (AGENTS.md §2). */
export function openApiDocument(): Record<string, unknown> {
  return {
    openapi: "3.1.0",
    info: { title: "Hass ERP API", version: "0.0.0" },
    paths: {
      "/health": {
        get: {
          summary: "Kiểm tra sức khỏe API",
          responses: {
            "200": {
              description: "OK",
              content: {
                "application/json": { schema: zodToJsonSchema(envelopeOk) },
              },
            },
          },
        },
      },
      "/me": {
        get: {
          summary: "Thông tin người dùng từ JWT",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": {
              description: "OK",
              content: {
                "application/json": { schema: zodToJsonSchema(envelopeOk) },
              },
            },
            "401": {
              description: "Chưa xác thực",
              content: {
                "application/json": { schema: zodToJsonSchema(envelopeErr) },
              },
            },
          },
        },
      },
    },
    components: {
      securitySchemes: {
        bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
      },
    },
  };
}
