import { Decimal, KernelError } from "@hass/core";
import type { PoolClient } from "pg";

export interface BudgetRecord {
  id: string; companyId: string; accountId: string; costCenterId: string | null;
  fiscalYear: number; amount: string;
}
export async function createBudget(client: PoolClient, tenantId: string, input: {
  companyId: string; accountId: string; costCenterId?: string; fiscalYear: number; amount: string;
}): Promise<BudgetRecord> {
  const amount = new Decimal(input.amount);
  if (amount.lt(0)) throw new KernelError("VALIDATION", "Ngân sách không được âm", { amount: ">= 0" });
  const r = await client.query<{
    id: string; company_id: string; account_id: string; cost_center_id: string | null;
    fiscal_year: number; amount: string;
  }>(
    `INSERT INTO budget (tenant_id, company_id, account_id, cost_center_id, fiscal_year, amount)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (tenant_id, company_id, account_id,
       COALESCE(cost_center_id, '00000000-0000-0000-0000-000000000000'::uuid), fiscal_year)
     DO UPDATE SET amount = EXCLUDED.amount
     RETURNING id, company_id, account_id, cost_center_id, fiscal_year, amount::text`,
    [tenantId, input.companyId, input.accountId, input.costCenterId ?? null,
     input.fiscalYear, amount.toString()]);
  const row = r.rows[0] as NonNullable<typeof r.rows[0]>;
  return { id: row.id, companyId: row.company_id, accountId: row.account_id,
    costCenterId: row.cost_center_id, fiscalYear: row.fiscal_year, amount: row.amount };
}

export interface BudgetVarianceRow {
  accountId: string; accountNumber: string; accountName: string; rootType: string;
  costCenterId: string | null; fiscalYear: number;
  budget: string; actual: string; remaining: string; usedPercent: string;
}
/** Chênh lệch ngân sách: thực tế từ GL trong năm (chi phí Nợ-Có, doanh thu Có-Nợ). */
export async function budgetVariance(client: PoolClient, tenantId: string, filter: {
  companyId: string; fiscalYear: number;
}): Promise<BudgetVarianceRow[]> {
  const r = await client.query<{
    account_id: string; account_number: string; name: string; root_type: string;
    cost_center_id: string | null; fiscal_year: number; amount: string; actual: string;
  }>(
    `SELECT b.account_id, a.account_number, a.name, a.root_type, b.cost_center_id,
       b.fiscal_year, b.amount::text,
       COALESCE(SUM(CASE WHEN a.root_type = 'Income' THEN g.credit - g.debit
                         ELSE g.debit - g.credit END), 0)::text AS actual
     FROM budget b
     JOIN account a ON a.id = b.account_id
     LEFT JOIN gl_entry g ON g.tenant_id = b.tenant_id AND g.company_id = b.company_id
       AND g.account_id = b.account_id
       AND (b.cost_center_id IS NULL OR g.cost_center_id = b.cost_center_id)
       AND EXTRACT(YEAR FROM g.posting_date) = b.fiscal_year
     WHERE b.tenant_id=$1 AND b.company_id=$2 AND b.fiscal_year=$3
     GROUP BY b.id, b.account_id, a.account_number, a.name, a.root_type,
       b.cost_center_id, b.fiscal_year, b.amount, a.path
     ORDER BY a.path`,
    [tenantId, filter.companyId, filter.fiscalYear]);
  return r.rows.map((row) => {
    const budget = new Decimal(row.amount);
    const actual = new Decimal(row.actual);
    return {
      accountId: row.account_id, accountNumber: row.account_number, accountName: row.name,
      rootType: row.root_type, costCenterId: row.cost_center_id, fiscalYear: row.fiscal_year,
      budget: budget.toFixed(4), actual: actual.toFixed(4),
      remaining: budget.minus(actual).toFixed(4),
      usedPercent: budget.isZero() ? "0.00" : actual.div(budget).times(100).toFixed(2),
    };
  });
}
