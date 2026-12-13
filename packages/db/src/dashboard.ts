import { Decimal } from "@hass/core";
import type { PoolClient } from "pg";

/** Dashboard M9-T05: KPI + biểu đồ tính phía server từ sổ thật (P1/P6),
 * lọc thẻ theo vai trò ở server. */
export interface DashboardCard { key: string; label: string; value: string; kind: "money" | "count" }
export interface DashboardPoint {
  period: string; revenue: string; expense: string;
  revenuePercent: string; expensePercent: string;
}
export interface DashboardData { cards: DashboardCard[]; chart: DashboardPoint[] }

const fmt = (v: Decimal) => v.toFixed(4);
const FINANCE_ROLES = ["System Manager", "Accountant"];
const SALES_ROLES = ["System Manager", "Accountant", "Sales User"];
const STOCK_ROLES = ["System Manager", "Accountant", "Stock User"];

export async function dashboard(client: PoolClient, tenantId: string, filter: {
  companyId: string; roles: string[]; asOfDate?: string;
}): Promise<DashboardData> {
  const asOf = filter.asOfDate ?? new Date().toISOString().slice(0, 10);
  const period = asOf.slice(0, 7);
  const yearStartPeriod = `${asOf.slice(0, 4)}-01`;
  const has = (roles: string[]) => filter.roles.some((r) => roles.includes(r));
  const cards: DashboardCard[] = [];

  const scalar = async (sql: string, params: unknown[]): Promise<Decimal> => {
    const r = await client.query<{ v: string | null }>(sql, params);
    return new Decimal(r.rows[0]?.v ?? "0");
  };

  if (has(FINANCE_ROLES)) {
    const revenue = await scalar(
      `SELECT COALESCE(SUM(b.credit-b.debit),0)::text AS v FROM account_balance b
       JOIN account a ON a.id=b.account_id
       WHERE b.tenant_id=$1 AND b.company_id=$2 AND a.root_type='Income' AND NOT a.is_group
         AND b.period BETWEEN $3 AND $4`,
      [tenantId, filter.companyId, yearStartPeriod, period]);
    const expense = await scalar(
      `SELECT COALESCE(SUM(b.debit-b.credit),0)::text AS v FROM account_balance b
       JOIN account a ON a.id=b.account_id
       WHERE b.tenant_id=$1 AND b.company_id=$2 AND a.root_type='Expense' AND NOT a.is_group
         AND b.period BETWEEN $3 AND $4`,
      [tenantId, filter.companyId, yearStartPeriod, period]);
    const cash = await scalar(
      `SELECT COALESCE(SUM(b.debit-b.credit),0)::text AS v FROM account_balance b
       JOIN account a ON a.id=b.account_id
       WHERE b.tenant_id=$1 AND b.company_id=$2 AND a.account_type IN ('Cash','Bank')
         AND NOT a.is_group AND b.period <= $3`,
      [tenantId, filter.companyId, period]);
    const receivable = await scalar(
      `SELECT COALESCE(SUM(amount_in_company_currency),0)::text AS v FROM payment_ledger_entry
       WHERE tenant_id=$1 AND company_id=$2 AND party_type='Customer' AND posting_date <= $3`,
      [tenantId, filter.companyId, asOf]);
    const payable = await scalar(
      `SELECT COALESCE(SUM(amount_in_company_currency),0)::text AS v FROM payment_ledger_entry
       WHERE tenant_id=$1 AND company_id=$2 AND party_type='Supplier' AND posting_date <= $3`,
      [tenantId, filter.companyId, asOf]);
    cards.push(
      { key: "revenue", label: "Doanh thu năm nay", value: fmt(revenue), kind: "money" },
      { key: "profit", label: "Lợi nhuận năm nay", value: fmt(revenue.minus(expense)), kind: "money" },
      { key: "cash", label: "Tiền mặt & ngân hàng", value: fmt(cash), kind: "money" },
      { key: "receivable", label: "Phải thu khách hàng", value: fmt(receivable), kind: "money" },
      { key: "payable", label: "Phải trả nhà cung cấp", value: fmt(payable), kind: "money" },
    );
  }
  if (has(SALES_ROLES)) {
    const openOrders = await scalar(
      `SELECT COUNT(*)::text AS v FROM document
       WHERE tenant_id=$1 AND doctype='Sales Order' AND docstatus=1
         AND COALESCE((data->>'per_delivered')::numeric,0) < 100`,
      [tenantId]);
    const overdue = await scalar(
      `SELECT COUNT(*)::text AS v FROM document
       WHERE tenant_id=$1 AND doctype='Sales Invoice' AND docstatus=1
         AND COALESCE((data->>'outstanding_amount')::numeric,0) > 0
         AND data->>'due_date' IS NOT NULL AND data->>'due_date' < $2`,
      [tenantId, asOf]);
    cards.push(
      { key: "openSalesOrders", label: "Đơn bán chưa giao hết", value: openOrders.toFixed(0), kind: "count" },
      { key: "overdueInvoices", label: "Hóa đơn quá hạn thu", value: overdue.toFixed(0), kind: "count" },
    );
  }
  if (has(STOCK_ROLES)) {
    const stockValue = await scalar(
      `SELECT COALESCE(SUM(stock_value),0)::text AS v FROM bin
       WHERE tenant_id=$1 AND company_id=$2`,
      [tenantId, filter.companyId]);
    const lowStock = await scalar(
      `SELECT COUNT(*)::text AS v FROM item_reorder r
       LEFT JOIN bin b ON b.tenant_id=r.tenant_id AND b.item_id=r.item_id
         AND b.warehouse_id=r.warehouse_id
       WHERE r.tenant_id=$1 AND COALESCE(b.actual_qty,0) <= r.reorder_level`,
      [tenantId]);
    cards.push(
      { key: "stockValue", label: "Giá trị tồn kho", value: fmt(stockValue), kind: "money" },
      { key: "lowStock", label: "Mặt hàng sắp hết", value: lowStock.toFixed(0), kind: "count" },
    );
  }

  let chart: DashboardPoint[] = [];
  if (has(FINANCE_ROLES)) {
    const r = await client.query<{ period: string; revenue: string; expense: string }>(
      `SELECT b.period,
         COALESCE(SUM(b.credit-b.debit) FILTER (WHERE a.root_type='Income'),0)::text AS revenue,
         COALESCE(SUM(b.debit-b.credit) FILTER (WHERE a.root_type='Expense'),0)::text AS expense
       FROM account_balance b JOIN account a ON a.id=b.account_id
       WHERE b.tenant_id=$1 AND b.company_id=$2 AND NOT a.is_group
         AND a.root_type IN ('Income','Expense') AND b.period <= $3
       GROUP BY b.period ORDER BY b.period DESC LIMIT 12`,
      [tenantId, filter.companyId, period]);
    const points = r.rows.reverse().map((row) => ({
      period: row.period, revenue: new Decimal(row.revenue), expense: new Decimal(row.expense),
    }));
    const max = points.reduce(
      (m, p) => Decimal.max(m, p.revenue.abs(), p.expense.abs()), new Decimal(0));
    const percent = (v: Decimal) =>
      max.isZero() ? "0" : v.abs().div(max).times(100).toFixed(1);
    chart = points.map((p) => ({
      period: p.period, revenue: fmt(p.revenue), expense: fmt(p.expense),
      revenuePercent: percent(p.revenue), expensePercent: percent(p.expense),
    }));
  }
  return { cards, chart };
}
