import { Decimal } from "@hass/core";
import type { PoolClient } from "pg";

/** Báo cáo tài chính M9-T01: server tính từ projection account_balance (§4.5, P1),
 * tiền chuỗi decimal (P3), đối soát tự động với GL. */
export interface FinancialRow {
  accountId: string; accountNumber: string; accountName: string;
  rootType: string; isGroup: boolean; depth: number; amount: string;
}
interface AccountAgg {
  id: string; account_number: string; name: string; root_type: string;
  account_type: string | null; is_group: boolean; depth: number;
  debit: string; credit: string;
}
const fmt = (v: Decimal) => v.toFixed(4);

/** Tổng hợp projection theo tài khoản trong khoảng kỳ (YYYY-MM), hoặc lũy kế tới kỳ. */
async function aggregate(
  client: PoolClient, tenantId: string, companyId: string,
  fromPeriod: string | null, toPeriod: string,
): Promise<AccountAgg[]> {
  const r = await client.query<AccountAgg>(
    `SELECT a.id, a.account_number, a.name, a.root_type, a.account_type, a.is_group,
       nlevel(a.path) AS depth,
       COALESCE(SUM(b.debit),0)::text AS debit, COALESCE(SUM(b.credit),0)::text AS credit
     FROM account a
     LEFT JOIN account_balance b ON b.account_id=a.id AND b.tenant_id=a.tenant_id
       AND b.company_id=a.company_id AND b.period <= $4
       AND ($3::text IS NULL OR b.period >= $3)
     WHERE a.tenant_id=$1 AND a.company_id=$2
     GROUP BY a.id, a.account_number, a.name, a.root_type, a.account_type, a.is_group, a.path
     ORDER BY a.path`,
    [tenantId, companyId, fromPeriod, toPeriod]);
  return r.rows;
}

/** Đối soát projection với GL trong kỳ: tổng Nợ/Có hai nguồn phải bằng nhau. */
async function glCheck(client: PoolClient, tenantId: string, companyId: string,
  fromDate: string | null, toDate: string, projDebit: Decimal, projCredit: Decimal) {
  const gl = await client.query<{ debit: string; credit: string }>(
    `SELECT COALESCE(SUM(debit),0)::text AS debit, COALESCE(SUM(credit),0)::text AS credit
     FROM gl_entry WHERE tenant_id=$1 AND company_id=$2 AND posting_date <= $4
       AND ($3::date IS NULL OR posting_date >= $3)`,
    [tenantId, companyId, fromDate, toDate]);
  const glDebit = gl.rows[0]?.debit ?? "0"; const glCredit = gl.rows[0]?.credit ?? "0";
  return {
    balanced: new Decimal(glDebit).equals(projDebit) && new Decimal(glCredit).equals(projCredit),
    glDebit, glCredit,
  };
}

function toRow(r: AccountAgg, amount: Decimal): FinancialRow {
  return {
    accountId: r.id, accountNumber: r.account_number, accountName: r.name,
    rootType: r.root_type, isGroup: r.is_group, depth: r.depth, amount: fmt(amount),
  };
}
/** Số dư theo chiều tự nhiên: Asset/Expense Nợ-Có; Liability/Equity/Income Có-Nợ. */
function natural(r: AccountAgg): Decimal {
  const d = new Decimal(r.debit); const c = new Decimal(r.credit);
  return r.root_type === "Asset" || r.root_type === "Expense" ? d.minus(c) : c.minus(d);
}

export async function profitLoss(client: PoolClient, tenantId: string, filter: {
  companyId: string; fromDate: string; toDate: string;
}) {
  const rows = await aggregate(client, tenantId, filter.companyId,
    filter.fromDate.slice(0, 7), filter.toDate.slice(0, 7));
  const incomeRows: FinancialRow[] = []; const expenseRows: FinancialRow[] = [];
  let totalIncome = new Decimal(0); let totalExpense = new Decimal(0);
  let projDebit = new Decimal(0); let projCredit = new Decimal(0);
  for (const r of rows) {
    if (!r.is_group) {
      projDebit = projDebit.plus(r.debit); projCredit = projCredit.plus(r.credit);
    }
    if (r.root_type !== "Income" && r.root_type !== "Expense") continue;
    const amount = natural(r);
    if (r.root_type === "Income") {
      incomeRows.push(toRow(r, amount));
      if (!r.is_group) totalIncome = totalIncome.plus(amount);
    } else {
      expenseRows.push(toRow(r, amount));
      if (!r.is_group) totalExpense = totalExpense.plus(amount);
    }
  }
  return {
    incomeRows, expenseRows,
    totalIncome: fmt(totalIncome), totalExpense: fmt(totalExpense),
    netProfit: fmt(totalIncome.minus(totalExpense)),
    glCheck: await glCheck(client, tenantId, filter.companyId, filter.fromDate, filter.toDate, projDebit, projCredit),
  };
}

export async function balanceSheet(client: PoolClient, tenantId: string, filter: {
  companyId: string; asOfDate: string;
}) {
  const rows = await aggregate(client, tenantId, filter.companyId, null, filter.asOfDate.slice(0, 7));
  const sections: Record<string, FinancialRow[]> = { Asset: [], Liability: [], Equity: [] };
  const totals: Record<string, Decimal> = { Asset: new Decimal(0), Liability: new Decimal(0), Equity: new Decimal(0) };
  let earnings = new Decimal(0);
  let projDebit = new Decimal(0); let projCredit = new Decimal(0);
  for (const r of rows) {
    if (!r.is_group) {
      projDebit = projDebit.plus(r.debit); projCredit = projCredit.plus(r.credit);
      // Lãi kỳ chưa kết chuyển: thu nhập - chi phí lũy kế nằm trong vốn.
      if (r.root_type === "Income") earnings = earnings.plus(natural(r));
      if (r.root_type === "Expense") earnings = earnings.minus(natural(r));
    }
    const section = sections[r.root_type];
    if (section) {
      section.push(toRow(r, natural(r)));
      if (!r.is_group) totals[r.root_type] = (totals[r.root_type] as Decimal).plus(natural(r));
    }
  }
  const assets = totals["Asset"] as Decimal;
  const liabEquity = (totals["Liability"] as Decimal).plus(totals["Equity"] as Decimal).plus(earnings);
  return {
    assetRows: sections["Asset"] ?? [], liabilityRows: sections["Liability"] ?? [],
    equityRows: sections["Equity"] ?? [],
    totalAssets: fmt(assets), totalLiabilities: fmt(totals["Liability"] as Decimal),
    totalEquity: fmt(totals["Equity"] as Decimal), currentEarnings: fmt(earnings),
    totalLiabilitiesAndEquity: fmt(liabEquity),
    balanced: assets.equals(liabEquity),
    glCheck: await glCheck(client, tenantId, filter.companyId, null, filter.asOfDate, projDebit, projCredit),
  };
}

/** Lưu chuyển tiền: phân loại theo tài khoản đối ứng trong cùng voucher GL;
 * đối soát biến động tiền với projection tài khoản Cash/Bank. */
export async function cashFlow(client: PoolClient, tenantId: string, filter: {
  companyId: string; fromDate: string; toDate: string;
}) {
  const cash = await client.query<{ id: string }>(
    `SELECT id FROM account WHERE tenant_id=$1 AND company_id=$2 AND NOT is_group
       AND account_type IN ('Cash','Bank')`,
    [tenantId, filter.companyId]);
  const cashIds = cash.rows.map((r) => r.id);
  const sums = { operating: new Decimal(0), investing: new Decimal(0), financing: new Decimal(0) };
  if (cashIds.length > 0) {
    const r = await client.query<{ root_type: string; account_type: string | null; amount: string }>(
      `SELECT a.root_type, a.account_type, (-SUM(g.debit - g.credit))::text AS amount
       FROM gl_entry g JOIN account a ON a.id = g.account_id
       WHERE g.tenant_id=$1 AND g.company_id=$2
         AND g.posting_date BETWEEN $3 AND $4
         AND NOT (g.account_id = ANY($5::uuid[]))
         AND (g.voucher_type, g.voucher_id) IN (
           SELECT voucher_type, voucher_id FROM gl_entry
           WHERE tenant_id=$1 AND company_id=$2 AND account_id = ANY($5::uuid[])
             AND posting_date BETWEEN $3 AND $4)
       GROUP BY a.root_type, a.account_type`,
      [tenantId, filter.companyId, filter.fromDate, filter.toDate, cashIds]);
    for (const row of r.rows) {
      const amount = new Decimal(row.amount);
      if (row.account_type === "Fixed Asset" || row.account_type === "Accumulated Depreciation") {
        sums.investing = sums.investing.plus(amount);
      } else if (row.root_type === "Equity" || row.root_type === "Liability") {
        sums.financing = sums.financing.plus(amount);
      } else {
        sums.operating = sums.operating.plus(amount);
      }
    }
  }
  const bal = async (periodOp: string, period: string) => {
    if (cashIds.length === 0) return new Decimal(0);
    const r = await client.query<{ bal: string }>(
      `SELECT COALESCE(SUM(debit-credit),0)::text AS bal FROM account_balance
       WHERE tenant_id=$1 AND company_id=$2 AND account_id = ANY($3::uuid[]) AND period ${periodOp} $4`,
      [tenantId, filter.companyId, cashIds, period]);
    return new Decimal(r.rows[0]?.bal ?? "0");
  };
  const openingCash = await bal("<", filter.fromDate.slice(0, 7));
  const closingCash = await bal("<=", filter.toDate.slice(0, 7));
  const netChange = sums.operating.plus(sums.investing).plus(sums.financing);
  return {
    operating: fmt(sums.operating), investing: fmt(sums.investing), financing: fmt(sums.financing),
    netChange: fmt(netChange), openingCash: fmt(openingCash), closingCash: fmt(closingCash),
    reconciled: openingCash.plus(netChange).equals(closingCash),
  };
}

/** So sánh kỳ trước M9-X3: kỳ trước cùng độ dài ngày, chênh lệch/% server tính. */
function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
const variance = (current: string, previous: string) => {
  const diff = new Decimal(current).minus(previous);
  return {
    amount: fmt(diff),
    percent: new Decimal(previous).isZero() ? null
      : diff.div(new Decimal(previous).abs()).times(100).toFixed(1),
  };
};

export async function profitLossComparative(client: PoolClient, tenantId: string, filter: {
  companyId: string; fromDate: string; toDate: string;
}) {
  const lengthDays = Math.round(
    (Date.parse(filter.toDate) - Date.parse(filter.fromDate)) / 86_400_000) + 1;
  const previousToDate = shiftDate(filter.fromDate, -1);
  // Kỳ tròn tháng: kỳ trước là các tháng lịch liền trước; kỳ lẻ: cùng số ngày.
  const [fy, fm, fd] = filter.fromDate.split("-").map(Number) as [number, number, number];
  const [ty, tm] = filter.toDate.split("-").map(Number) as [number, number];
  const monthsSpan = (ty - fy) * 12 + (tm - fm) + 1;
  const previousFromDate = fd === 1
    ? new Date(Date.UTC(fy, fm - 1 - monthsSpan, 1)).toISOString().slice(0, 10)
    : shiftDate(previousToDate, -(lengthDays - 1));
  const current = await profitLoss(client, tenantId, filter);
  const previous = await profitLoss(client, tenantId, {
    companyId: filter.companyId, fromDate: previousFromDate, toDate: previousToDate,
  });
  const income = variance(current.totalIncome, previous.totalIncome);
  const expense = variance(current.totalExpense, previous.totalExpense);
  const netProfit = variance(current.netProfit, previous.netProfit);
  return {
    current, previous, previousFromDate, previousToDate,
    variance: {
      income: income.amount, incomePercent: income.percent,
      expense: expense.amount, expensePercent: expense.percent,
      netProfit: netProfit.amount, netProfitPercent: netProfit.percent,
    },
  };
}

export async function balanceSheetComparative(client: PoolClient, tenantId: string, filter: {
  companyId: string; asOfDate: string;
}) {
  // Kỳ trước: cuối tháng trước.
  const [y, m] = filter.asOfDate.split("-").map(Number) as [number, number];
  const prev = new Date(Date.UTC(y, m - 1, 0));
  const previousAsOfDate = prev.toISOString().slice(0, 10);
  const current = await balanceSheet(client, tenantId, filter);
  const previous = await balanceSheet(client, tenantId, {
    companyId: filter.companyId, asOfDate: previousAsOfDate,
  });
  return {
    current, previous, previousAsOfDate,
    variance: {
      assets: variance(current.totalAssets, previous.totalAssets).amount,
      liabilities: variance(current.totalLiabilities, previous.totalLiabilities).amount,
      equity: variance(current.totalEquity, previous.totalEquity).amount,
    },
  };
}
