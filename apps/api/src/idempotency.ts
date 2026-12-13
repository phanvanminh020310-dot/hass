import { claimIdempotency, completeIdempotency, withTenant } from "@hass/db";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { ApiError } from "./errors.js";

/**
 * Bọc handler POST ghi: có Idempotency-Key thì lặp lại trả cùng kết quả (§3-A8).
 * Handler nhận client trong transaction tenant; kết quả lưu cùng transaction.
 */
export function withIdempotency(
  pool: Pool,
  handler: (request: FastifyRequest) => Promise<unknown>,
): (request: FastifyRequest, reply: FastifyReply) => Promise<unknown> {
  return async (request, reply) => {
    const key = request.headers["idempotency-key"];
    const tenantId = request.auth?.tenantId;
    if (typeof key !== "string" || key.length === 0 || !tenantId) {
      return handler(request);
    }
    return withTenant(pool, tenantId, async (client) => {
      const claim = await claimIdempotency(client, tenantId, key);
      if (claim.state === "completed") {
        reply.header("idempotency-replayed", "true");
        return claim.response;
      }
      if (claim.state === "in_progress") {
        throw new ApiError("CONFLICT", "Yêu cầu với Idempotency-Key này đang được xử lý");
      }
      const result = await handler(request);
      await completeIdempotency(client, tenantId, key, result);
      return result;
    });
  };
}
