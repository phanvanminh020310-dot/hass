import { Decimal, KernelError } from "@hass/core";
import type { PoolClient } from "pg";
import { postGL, type GLEntryInput } from "./gl.js";
import { lockPeriod } from "./period.js";

/**
 * Period Closing Voucher: kết chuyển số dư Income/Expense đến ngày cuối kỳ
 * về Lợi nhuận chưa phân phối (retained_earnings_account_id), rồi khóa kỳ.
 * Idempotent theo voucher PCV-<abbr>-<date>. Chạy trong transaction caller (P4).
 */
export async function closePeriod(client: PoolClient, tenantId: string, input: {
  companyId: string; periodEndDate: string;
}): Promise<{ voucherId: string; netProfit: string; alreadyClosed: boolean }> {
  const company = await client.query<{ abbr: string; retained_earnings_account_id: string | null }>(
    "SELECT abbr, retained_earnings_account_id FROM company WHERE tenant_id=$1 AND id=$2",
    [tenantId, input.companyId]);
  const row = company.rows[0];
  if (!row) throw new KernelError("NOT_FOUND", "Công ty không tồn tại");
  if (!row.retained_earnings_account_id) {
    throw new KernelError("VALIDATION", "Công ty chưa cấu hình tài khoản lợi nhuận chưa phân phối");
  }
  const voucherId = `PCV-${row.abbr}-${input.periodEndDate}`;
  const existing = await client.query<{ net: string }>(
    `SELECT COALESCE(SUM(credit - debit),0)::text AS net FROM gl_entry
     WHERE tenant_id=$1 AND company_id=$2 AND voucher_type='Period Closing Voucher'
       AND voucher_id=$3 AND account_id=$4`,
    [tenantId, input.companyId, voucherId, row.retained_earnings_account_id]);
  const existingCount = await client.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM gl_entry
     WHERE tenant_id=$1 AND company_id=$2 AND voucher_id=$3`,
    [tenantId, input.companyId, voucherId]);
  if (Number(existingCount.rows[0]?.n ?? 0) > 0) {
    return { voucherId, netProfit: new Decimal(existing.rows[0]?.net ?? 0).toFixed(4), alreadyClosed: true };
  }
  const balances = await client.query<{ account_id: string; root_type: string; bal: string }>(
    `SELECT a.id AS account_id, a.root_type, (SUM(g.debit) - SUM(g.credit))::text AS bal
     FROM gl_entry g JOIN account a ON a.id = g.account_id
     WHERE g.tenant_id=$1 AND g.company_id=$2 AND g.posting_date <= $3
       AND a.root_type IN ('Income','Expense') AND NOT a.is_group
     GROUP BY a.id, a.root_type
     HAVING SUM(g.debit) <> SUM(g.credit)`,
    [tenantId, input.companyId, input.periodEndDate]);
  const entries: GLEntryInput[] = [];
  let netProfit = new Decimal(0);
  for (const balance of balances.rows) {
    const bal = new Decimal(balance.bal); // Nợ - Có
    // Đảo số dư: bal>0 ghi Có, bal<0 ghi Nợ.
    entries.push({
      accountId: balance.account_id,
      ...(bal.gt(0) ? { credit: bal.toString() } : { debit: bal.abs().toString() }),
      remarks: `Kết chuyển kỳ đến ${input.periodEndDate}`,
    });
    netProfit = netProfit.minus(bal); // doanh thu Có (bal âm) làm tăng lãi
  }
  if (entries.length === 0) {
    await lockPeriod(client, tenantId, input.companyId, input.periodEndDate);
    return { voucherId, netProfit: "0.0000", alreadyClosed: false };
  }
  if (!netProfit.isZero()) {
    entries.push({
      accountId: row.retained_earnings_account_id,
      ...(netProfit.gt(0) ? { credit: netProfit.toString() } : { debit: netProfit.abs().toString() }),
      remarks: netProfit.gt(0) ? "Lãi kết chuyển" : "Lỗ kết chuyển",
    });
  }
  await postGL(client, tenantId, {
    companyId: input.companyId, postingDate: input.periodEndDate,
    voucherType: "Period Closing Voucher", voucherId,
  }, entries);
  await lockPeriod(client, tenantId, input.companyId, input.periodEndDate);
  return { voucherId, netProfit: netProfit.toFixed(4), alreadyClosed: false };
}
