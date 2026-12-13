import { Decimal, KernelError } from "@hass/core";
import type { PoolClient } from "pg";

export interface PaymentTermsRowInput {
  portion: string; dueDays: number; description?: string;
}
export interface PaymentScheduleEntry {
  dueDate: string; portion: string; amount: string; description?: string;
}

export async function createPaymentTermsTemplate(
  client: PoolClient, tenantId: string,
  input: { name: string; rows: PaymentTermsRowInput[] },
): Promise<{ name: string; rows: PaymentTermsRowInput[] }> {
  const total = input.rows.reduce((s, r) => s.plus(new Decimal(r.portion)), new Decimal(0));
  if (!total.equals(100)) {
    throw new KernelError("VALIDATION", `Tổng tỷ lệ đợt thanh toán phải = 100%, hiện ${total.toString()}%`);
  }
  const r = await client.query<{ id: string }>(
    `INSERT INTO payment_terms_template (tenant_id, name) VALUES ($1,$2)
     ON CONFLICT (tenant_id, name) DO UPDATE SET name=EXCLUDED.name RETURNING id`,
    [tenantId, input.name]);
  const templateId = r.rows[0]?.id ?? "";
  await client.query("DELETE FROM payment_terms_row WHERE tenant_id=$1 AND template_id=$2",
    [tenantId, templateId]);
  for (const [i, row] of input.rows.entries()) {
    await client.query(
      `INSERT INTO payment_terms_row (tenant_id, template_id, idx, portion, due_days, description)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [tenantId, templateId, i + 1, row.portion, row.dueDays, row.description ?? null]);
  }
  return input;
}

export async function getPaymentTermsRows(
  client: PoolClient, tenantId: string, name: string,
): Promise<PaymentTermsRowInput[]> {
  const r = await client.query<{ portion: string; due_days: number; description: string | null }>(
    `SELECT row.portion::text, row.due_days, row.description
     FROM payment_terms_template t JOIN payment_terms_row row ON row.template_id=t.id
     WHERE t.tenant_id=$1 AND t.name=$2 ORDER BY row.idx`, [tenantId, name]);
  return r.rows.map((x) => ({
    portion: x.portion, dueDays: x.due_days,
    ...(x.description ? { description: x.description } : {}),
  }));
}

/** Lịch thanh toán: đợt cuối nhận phần dư làm tròn, tổng = grand_total. */
export function buildPaymentSchedule(
  rows: PaymentTermsRowInput[], grandTotal: string, postingDate: string,
): PaymentScheduleEntry[] {
  const grand = new Decimal(grandTotal);
  let allocated = new Decimal(0);
  return rows.map((row, i) => {
    const isLast = i === rows.length - 1;
    const amount = isLast
      ? grand.minus(allocated)
      : grand.times(new Decimal(row.portion)).div(100).toDecimalPlaces(2);
    allocated = allocated.plus(amount);
    const due = new Date(`${postingDate}T00:00:00Z`);
    due.setUTCDate(due.getUTCDate() + row.dueDays);
    return {
      dueDate: due.toISOString().slice(0, 10),
      portion: row.portion, amount: amount.toString(),
      ...(row.description ? { description: row.description } : {}),
    };
  });
}
