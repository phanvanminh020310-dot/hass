import { Decimal } from "@hass/core";
import type { PoolClient } from "pg";

export interface GLReportRow {
  id: string; postingDate: string; accountId: string; accountNumber: string; accountName: string;
  debit: string; credit: string; balance: string;
  voucherType: string; voucherId: string; partyType: string | null; partyId: string | null;
  costCenterId: string | null; dimensions: Record<string, string>; remarks: string | null;
  cancelled: boolean;
}
export interface GLFilter {
  companyId: string; fromDate?: string; toDate?: string; accountId?: string;
  costCenterId?: string; partyId?: string; dimension?: { name: string; value: string };
  financeBook?: string;
  limit?: number;
}
/** Sổ cái chi tiết: số dư lũy kế theo tài khoản tính ở server (P1), tiền chuỗi decimal (P3). */
export async function generalLedger(client: PoolClient, tenantId: string, filter: GLFilter):
  Promise<{ rows: GLReportRow[] }> {
  // M10-X5: duyệt tài khoản theo path rồi truy vấn từng tài khoản bằng index
  // (tenant, company, account, posting_date, created_at, id) với LIMIT còn lại,
  // thay vì join+sort toàn bộ GL trước LIMIT (p95 1630ms trên 1M dòng).
  const limit = Math.min(filter.limit ?? 500, 2000);
  const accounts = await client.query<{ id: string; account_number: string; name: string }>(
    `SELECT id, account_number, name FROM account
     WHERE tenant_id=$1 AND company_id=$2 AND ($3::uuid IS NULL OR id=$3)
     ORDER BY path`,
    [tenantId, filter.companyId, filter.accountId ?? null]);
  type Row = {
    id: string; posting_date: string; account_id: string;
    debit: string; credit: string; voucher_type: string; voucher_id: string;
    party_type: string | null; party_id: string | null; cost_center_id: string | null;
    dimensions: Record<string, string>; remarks: string | null; cancelled: boolean;
  };
  const raw: (Row & { account_number: string; account_name: string })[] = [];
  for (const account of accounts.rows) {
    if (raw.length >= limit) break;
    const r = await client.query<Row>(
      `SELECT g.id, g.posting_date::text, g.account_id,
         g.debit::text, g.credit::text, g.voucher_type, g.voucher_id, g.party_type, g.party_id,
         g.cost_center_id, g.dimensions, g.remarks, g.cancelled
       FROM gl_entry_view g
       WHERE g.tenant_id=$1 AND g.company_id=$2 AND g.account_id=$3
         AND ($4::date IS NULL OR g.posting_date >= $4)
         AND ($5::date IS NULL OR g.posting_date <= $5)
         AND ($6::uuid IS NULL OR g.cost_center_id = $6)
         AND ($7::text IS NULL OR g.party_id = $7)
         AND ($8::text IS NULL OR g.dimensions->>$8 = $9)
         AND ($10::text IS NULL OR g.finance_book = $10)
       ORDER BY g.posting_date, g.created_at, g.id
       LIMIT $11`,
      [tenantId, filter.companyId, account.id, filter.fromDate ?? null,
       filter.toDate ?? null, filter.costCenterId ?? null, filter.partyId ?? null,
       filter.dimension?.name ?? null, filter.dimension?.value ?? null,
       filter.financeBook ?? null, limit - raw.length]);
    for (const row of r.rows) {
      raw.push({ ...row, account_number: account.account_number, account_name: account.name });
    }
  }
  const balances = new Map<string, Decimal>();
  if (filter.fromDate) {
    const opening = await client.query<{ account_id: string; bal: string }>(
      `SELECT account_id, (SUM(debit)-SUM(credit))::text AS bal FROM gl_entry
       WHERE tenant_id=$1 AND company_id=$2 AND posting_date < $3
         AND ($4::uuid IS NULL OR account_id=$4)
       GROUP BY account_id`,
      [tenantId, filter.companyId, filter.fromDate, filter.accountId ?? null]);
    for (const row of opening.rows) balances.set(row.account_id, new Decimal(row.bal));
  }
  const rows: GLReportRow[] = raw.map((row) => {
    const next = (balances.get(row.account_id) ?? new Decimal(0))
      .plus(row.debit).minus(row.credit);
    balances.set(row.account_id, next);
    return {
      id: row.id, postingDate: row.posting_date, accountId: row.account_id,
      accountNumber: row.account_number, accountName: row.account_name,
      debit: row.debit, credit: row.credit, balance: next.toFixed(4),
      voucherType: row.voucher_type, voucherId: row.voucher_id,
      partyType: row.party_type, partyId: row.party_id, costCenterId: row.cost_center_id,
      dimensions: row.dimensions ?? {}, remarks: row.remarks, cancelled: row.cancelled,
    };
  });
  return { rows };
}

export interface TrialBalanceRow {
  accountId: string; accountNumber: string; accountName: string; rootType: string;
  isGroup: boolean; depth: number;
  openingDebit: string; openingCredit: string; debit: string; credit: string;
  closingDebit: string; closingCredit: string;
}
/** Cân đối phát sinh đọc projection account_balance, đối chiếu tổng GL (§4.5). */
export async function trialBalance(client: PoolClient, tenantId: string, filter: {
  companyId: string; fromDate: string; toDate: string;
}): Promise<{
  rows: TrialBalanceRow[];
  totals: { openingDebit: string; openingCredit: string; debit: string; credit: string;
            closingDebit: string; closingCredit: string };
  glCheck: { balanced: boolean; glDebit: string; glCredit: string };
}> {
  const fromPeriod = filter.fromDate.slice(0, 7);
  const toPeriod = filter.toDate.slice(0, 7);
  const r = await client.query<{
    id: string; account_number: string; name: string; root_type: string; is_group: boolean;
    depth: number; opening: string; debit: string; credit: string;
  }>(
    `SELECT a.id, a.account_number, a.name, a.root_type, a.is_group, nlevel(a.path) AS depth,
       COALESCE(SUM(b.debit - b.credit) FILTER (WHERE b.period < $3), 0)::text AS opening,
       COALESCE(SUM(b.debit) FILTER (WHERE b.period BETWEEN $3 AND $4), 0)::text AS debit,
       COALESCE(SUM(b.credit) FILTER (WHERE b.period BETWEEN $3 AND $4), 0)::text AS credit
     FROM account a
     LEFT JOIN account_balance b ON b.account_id = a.id AND b.tenant_id = a.tenant_id AND b.company_id = a.company_id
     WHERE a.tenant_id=$1 AND a.company_id=$2
     GROUP BY a.id, a.account_number, a.name, a.root_type, a.is_group, a.path
     ORDER BY a.path`,
    [tenantId, filter.companyId, fromPeriod, toPeriod]);
  const split = (value: Decimal) => ({
    debit: value.gt(0) ? value.toFixed(4) : "0.0000",
    credit: value.lt(0) ? value.abs().toFixed(4) : "0.0000",
  });
  const rows: TrialBalanceRow[] = [];
  const totals = { openingDebit: new Decimal(0), openingCredit: new Decimal(0),
    debit: new Decimal(0), credit: new Decimal(0),
    closingDebit: new Decimal(0), closingCredit: new Decimal(0) };
  for (const row of r.rows) {
    const opening = new Decimal(row.opening);
    const debit = new Decimal(row.debit); const credit = new Decimal(row.credit);
    const closing = opening.plus(debit).minus(credit);
    const o = split(opening); const cl = split(closing);
    rows.push({
      accountId: row.id, accountNumber: row.account_number, accountName: row.name,
      rootType: row.root_type, isGroup: row.is_group, depth: row.depth,
      openingDebit: o.debit, openingCredit: o.credit,
      debit: debit.toFixed(4), credit: credit.toFixed(4),
      closingDebit: cl.debit, closingCredit: cl.credit,
    });
    if (!row.is_group) {
      totals.openingDebit = totals.openingDebit.plus(o.debit);
      totals.openingCredit = totals.openingCredit.plus(o.credit);
      totals.debit = totals.debit.plus(debit);
      totals.credit = totals.credit.plus(credit);
      totals.closingDebit = totals.closingDebit.plus(cl.debit);
      totals.closingCredit = totals.closingCredit.plus(cl.credit);
    }
  }
  const gl = await client.query<{ debit: string; credit: string }>(
    `SELECT COALESCE(SUM(debit),0)::text AS debit, COALESCE(SUM(credit),0)::text AS credit
     FROM gl_entry WHERE tenant_id=$1 AND company_id=$2 AND posting_date BETWEEN $3 AND $4`,
    [tenantId, filter.companyId, filter.fromDate, filter.toDate]);
  const glDebit = gl.rows[0]?.debit ?? "0"; const glCredit = gl.rows[0]?.credit ?? "0";
  return {
    rows,
    totals: {
      openingDebit: totals.openingDebit.toFixed(4), openingCredit: totals.openingCredit.toFixed(4),
      debit: totals.debit.toFixed(4), credit: totals.credit.toFixed(4),
      closingDebit: totals.closingDebit.toFixed(4), closingCredit: totals.closingCredit.toFixed(4),
    },
    glCheck: {
      balanced: new Decimal(glDebit).equals(totals.debit) && new Decimal(glCredit).equals(totals.credit),
      glDebit, glCredit,
    },
  };
}
