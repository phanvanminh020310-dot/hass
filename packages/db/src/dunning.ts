import { Decimal } from "@hass/core";
import type { PoolClient } from "pg";
import { emitOutbox } from "./outbox.js";

/** Dunning M9-X2 (M4-X5): nhắc nợ từ payment ledger quá hạn.
 * Cấp 1: quá hạn 1-30 ngày; cấp 2: 31-60; cấp 3: trên 60. Idempotent
 * theo unique (tenant, invoice, level); sự kiện outbox để gửi thông báo. */
export interface DunningNotice {
  id: string; customerId: string; invoiceName: string; level: number;
  outstandingAmount: string; dueDate: string; noticeDate: string;
  daysOverdue: number; status: string;
}
interface Row {
  id: string; customer_id: string; invoice_name: string; level: number;
  outstanding_amount: string; due_date: string; notice_date: string; status: string;
}
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
const toNotice = (r: Row, asOf: string): DunningNotice => ({
  id: r.id, customerId: r.customer_id, invoiceName: r.invoice_name, level: r.level,
  outstandingAmount: new Decimal(r.outstanding_amount).toFixed(4),
  dueDate: r.due_date, noticeDate: r.notice_date,
  daysOverdue: daysBetween(r.due_date, asOf), status: r.status,
});

export async function generateDunning(
  client: PoolClient, tenantId: string,
  input: { companyId: string; asOfDate: string },
): Promise<{ created: number; notices: DunningNotice[] }> {
  const overdue = await client.query<{
    party_id: string; invoice: string; outstanding: string; due_date: string;
  }>(
    `SELECT party_id, against_voucher_id AS invoice,
       SUM(amount_in_company_currency)::text AS outstanding,
       MIN(due_date)::text AS due_date
     FROM payment_ledger_entry
     WHERE tenant_id=$1 AND company_id=$2 AND party_type='Customer'
       AND against_voucher_type='Sales Invoice' AND posting_date <= $3
     GROUP BY party_id, against_voucher_id
     HAVING SUM(amount_in_company_currency) > 0 AND MIN(due_date) < $3
     ORDER BY MIN(due_date)`,
    [tenantId, input.companyId, input.asOfDate]);
  const notices: DunningNotice[] = [];
  for (const row of overdue.rows) {
    const days = daysBetween(row.due_date, input.asOfDate);
    const level = days > 60 ? 3 : days > 30 ? 2 : 1;
    const inserted = await client.query<Row>(
      `INSERT INTO dunning_notice (tenant_id, company_id, customer_id, invoice_name,
         level, outstanding_amount, due_date, notice_date)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (tenant_id, invoice_name, level) DO NOTHING
       RETURNING id, customer_id, invoice_name, level,
         outstanding_amount::text, due_date::text, notice_date::text, status`,
      [tenantId, input.companyId, row.party_id, row.invoice, level,
       row.outstanding, row.due_date, input.asOfDate]);
    const notice = inserted.rows[0];
    if (notice) {
      notices.push(toNotice(notice, input.asOfDate));
      await emitOutbox(client, tenantId, "dunning.issued", {
        customerId: row.party_id, invoiceName: row.invoice, level,
        outstandingAmount: row.outstanding, daysOverdue: days,
      });
    }
  }
  return { created: notices.length, notices };
}

export async function listDunning(
  client: PoolClient, tenantId: string, companyId: string, asOfDate?: string,
): Promise<DunningNotice[]> {
  const asOf = asOfDate;
  const r = await client.query<Row>(
    `SELECT id, customer_id, invoice_name, level, outstanding_amount::text,
       due_date::text, notice_date::text, status
     FROM dunning_notice WHERE tenant_id=$1 AND company_id=$2
     ORDER BY due_date, level`,
    [tenantId, companyId]);
  return r.rows.map((row) => toNotice(row, asOf ?? row.notice_date));
}
