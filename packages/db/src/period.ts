import { KernelError } from "@hass/core";
import type { PoolClient } from "pg";
import { registerGLPostHooks, type GLEntryRecord, type VoucherRef } from "./gl.js";

export async function lockPeriod(client: PoolClient, tenantId: string, companyId: string, lockDate: string): Promise<void> {
  await client.query(
    `INSERT INTO period_lock (tenant_id, company_id, lock_date) VALUES ($1,$2,$3)
     ON CONFLICT (tenant_id, company_id) DO UPDATE SET lock_date = GREATEST(period_lock.lock_date, EXCLUDED.lock_date)`,
    [tenantId, companyId, lockDate]);
}
export async function unlockPeriod(client: PoolClient, tenantId: string, companyId: string): Promise<void> {
  await client.query("DELETE FROM period_lock WHERE tenant_id=$1 AND company_id=$2", [tenantId, companyId]);
}
export async function getPeriodLock(client: PoolClient, tenantId: string, companyId: string): Promise<string | null> {
  const r = await client.query<{ lock_date: string }>(
    "SELECT lock_date::text FROM period_lock WHERE tenant_id=$1 AND company_id=$2", [tenantId, companyId]);
  return r.rows[0]?.lock_date ?? null;
}
async function assertPeriodOpen(client: PoolClient, tenantId: string, voucher: VoucherRef): Promise<void> {
  const lockDate = await getPeriodLock(client, tenantId, voucher.companyId);
  if (lockDate && voucher.postingDate <= lockDate) {
    throw new KernelError("PERIOD_CLOSED", `Kỳ kế toán đã khóa đến ${lockDate}, không ghi sổ ngày ${voucher.postingDate}`);
  }
}
async function applyProjection(client: PoolClient, tenantId: string, _voucher: VoucherRef,
  entries: GLEntryRecord[]): Promise<void> {
  for (const entry of entries) {
    await client.query(
      `INSERT INTO account_balance (tenant_id, company_id, account_id, period, debit, credit)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (tenant_id, company_id, account_id, period)
       DO UPDATE SET debit = account_balance.debit + EXCLUDED.debit,
                     credit = account_balance.credit + EXCLUDED.credit`,
      [tenantId, entry.companyId, entry.accountId, entry.postingDate.slice(0, 7), entry.debit, entry.credit]);
  }
}
// Đăng ký hook: mọi postGL/reverseGL đều kiểm tra kỳ khóa + cập nhật projection cùng transaction.
registerGLPostHooks({ beforePost: assertPeriodOpen, afterPost: applyProjection });

export interface BalanceMismatch { accountId: string; period: string; projection: string; glTotal: string }
/** Đối soát projection với tổng GL; trả danh sách lệch (rỗng = khớp). */
export async function reconcileBalances(client: PoolClient, tenantId: string, companyId: string): Promise<BalanceMismatch[]> {
  const r = await client.query<{ account_id: string; period: string; proj: string; gl: string }>(
    `WITH gl AS (
       SELECT account_id, to_char(posting_date,'YYYY-MM') AS period,
              SUM(debit) AS debit, SUM(credit) AS credit
       FROM gl_entry WHERE tenant_id=$1 AND company_id=$2 GROUP BY account_id, period)
     SELECT COALESCE(b.account_id, gl.account_id) AS account_id,
            COALESCE(b.period, gl.period) AS period,
            (COALESCE(b.debit,0)-COALESCE(b.credit,0))::text AS proj,
            (COALESCE(gl.debit,0)-COALESCE(gl.credit,0))::text AS gl
     FROM account_balance b
     FULL JOIN gl ON gl.account_id=b.account_id AND gl.period=b.period
       AND b.tenant_id=$1 AND b.company_id=$2
     WHERE COALESCE(b.debit,0) <> COALESCE(gl.debit,0) OR COALESCE(b.credit,0) <> COALESCE(gl.credit,0)`,
    [tenantId, companyId]);
  return r.rows.map((row) => ({ accountId: row.account_id, period: row.period, projection: row.proj, glTotal: row.gl }));
}
/** Dựng lại projection từ GL (sửa chữa vận hành; chạy trong transaction caller). */
export async function rebuildAccountBalance(client: PoolClient, tenantId: string, companyId: string): Promise<void> {
  await client.query("DELETE FROM account_balance WHERE tenant_id=$1 AND company_id=$2", [tenantId, companyId]);
  await client.query(
    `INSERT INTO account_balance (tenant_id, company_id, account_id, period, debit, credit)
     SELECT tenant_id, company_id, account_id, to_char(posting_date,'YYYY-MM'), SUM(debit), SUM(credit)
     FROM gl_entry WHERE tenant_id=$1 AND company_id=$2
     GROUP BY tenant_id, company_id, account_id, to_char(posting_date,'YYYY-MM')`,
    [tenantId, companyId]);
}
