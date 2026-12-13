import type { Pool, PoolClient } from "pg";
import { emitOutbox } from "./outbox.js";
import { postStockWithRepost, type StockRepostInput, type StockRepostJob } from "./stock-repost.js";
import { withTenant } from "./tenant.js";

/** Job nền repost >500 entry (§4.7 bước 5): hàng chờ + worker, banner UI đọc list. */
export async function listStockRepostJobs(
  client: PoolClient,
  tenantId: string,
  filter: { status?: string; voucherType?: string; voucherId?: string },
): Promise<StockRepostJob[]> {
  const r = await client.query<{
    id: string;
    company_id: string;
    item_id: string;
    warehouse_id: string;
    voucher_type: string;
    voucher_id: string;
    status: string;
    affected_count: number;
    error: string | null;
    result_entry_id: string | null;
  }>(
    `SELECT id, company_id, item_id, warehouse_id, voucher_type, voucher_id,
       status, affected_count, error, result_entry_id FROM stock_repost_job
     WHERE tenant_id=$1 AND ($2::text IS NULL OR status=$2)
       AND ($3::text IS NULL OR voucher_type=$3)
       AND ($4::text IS NULL OR voucher_id=$4)
     ORDER BY created_at DESC LIMIT 100`,
    [tenantId, filter.status ?? null, filter.voucherType ?? null, filter.voucherId ?? null],
  );
  return r.rows.map((j) => ({
    id: j.id,
    companyId: j.company_id,
    itemId: j.item_id,
    warehouseId: j.warehouse_id,
    voucherType: j.voucher_type,
    voucherId: j.voucher_id,
    status: j.status,
    affectedCount: j.affected_count,
    error: j.error,
    resultEntryId: j.result_entry_id,
  }));
}

/** Hủy job repost đang chờ của một chứng từ (khi hủy chứng từ trước khi job chạy). */
export async function cancelStockRepostJobs(
  client: PoolClient,
  tenantId: string,
  voucherType: string,
  voucherId: string,
): Promise<number> {
  const r = await client.query(
    `UPDATE stock_repost_job SET status='cancelled', updated_at=now()
     WHERE tenant_id=$1 AND voucher_type=$2 AND voucher_id=$3 AND status='reposting'`,
    [tenantId, voucherType, voucherId],
  );
  return r.rowCount ?? 0;
}

/** Worker job nền: mỗi job một transaction; lỗi ghi failed + lý do, không nuốt. */
export async function processStockRepostJobs(
  pool: Pool,
  tenantId: string,
  limit = 20,
): Promise<{ done: number; failed: number }> {
  const pending = await withTenant(pool, tenantId, (c) =>
    listStockRepostJobs(c, tenantId, { status: "reposting" }),
  );
  let done = 0;
  let failed = 0;
  for (const job of pending.slice(0, limit)) {
    try {
      await withTenant(pool, tenantId, async (c) => {
        const locked = await c.query<{ status: string; payload: StockRepostInput }>(
          "SELECT status, payload FROM stock_repost_job WHERE tenant_id=$1 AND id=$2 FOR UPDATE",
          [tenantId, job.id],
        );
        if (locked.rows[0]?.status !== "reposting") return;
        const result = await postStockWithRepost(c, tenantId, locked.rows[0].payload, {
          syncLimit: Number.MAX_SAFE_INTEGER,
        });
        await c.query(
          `UPDATE stock_repost_job SET status='done', error=NULL,
             result_entry_id=$3, updated_at=now() WHERE tenant_id=$1 AND id=$2`,
          [tenantId, job.id, result.status === "posted" ? result.entry.id : null],
        );
        await emitOutbox(c, tenantId, "stock.repost_done", {
          jobId: job.id,
          voucherId: job.voucherId,
        });
      });
      done += 1;
    } catch (error) {
      failed += 1;
      await withTenant(pool, tenantId, (c) =>
        c.query(
          `UPDATE stock_repost_job SET status='failed', error=$3, updated_at=now()
         WHERE tenant_id=$1 AND id=$2`,
          [tenantId, job.id, error instanceof Error ? error.message : String(error)],
        ),
      );
    }
  }
  return { done, failed };
}
