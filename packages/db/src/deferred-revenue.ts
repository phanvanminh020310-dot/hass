import { Decimal, KernelError } from "@hass/core";
import type { PoolClient } from "pg";
import { createAccount, listAccounts } from "./accounts.js";
import { postGL } from "./gl.js";

/** Doanh thu chưa thực hiện M9-X1 (M4-X4): setup Dr Doanh thu/Cr 3380,
 * ghi nhận từng tháng Dr 3380/Cr Doanh thu, idempotent theo (lịch, kỳ). */
export interface DeferredRevenue {
  id: string; companyId: string; invoiceName: string;
  totalAmount: string; recognizedAmount: string;
  startDate: string; months: number; status: string;
}
interface Row {
  id: string; company_id: string; invoice_name: string;
  total_amount: string; recognized_amount: string;
  start_date: string; months: number; status: string;
}
const toRecord = (r: Row): DeferredRevenue => ({
  id: r.id, companyId: r.company_id, invoiceName: r.invoice_name,
  totalAmount: new Decimal(r.total_amount).toFixed(4),
  recognizedAmount: new Decimal(r.recognized_amount).toFixed(4),
  startDate: r.start_date, months: r.months, status: r.status,
});
const COLS = "id, company_id, invoice_name, total_amount::text, recognized_amount::text, start_date::text, months, status";

async function accountId(client: PoolClient, tenantId: string, companyId: string, number: string) {
  const accounts = await listAccounts(client, tenantId, companyId);
  const found = accounts.find((a) => a.accountNumber === number);
  if (found) return found.id;
  if (number === "3380") {
    const parent = accounts.find((a) => a.accountNumber === "3000");
    const created = await createAccount(client, tenantId, {
      companyId, accountNumber: "3380", name: "Doanh thu chưa thực hiện",
      rootType: "Liability", accountType: "Deferred Revenue",
      ...(parent ? { parentId: parent.id } : {}),
    });
    return created.id;
  }
  throw new KernelError("VALIDATION", `Thiếu tài khoản ${number} trong sơ đồ tài khoản`);
}

export async function createDeferredRevenue(
  client: PoolClient, tenantId: string,
  input: { companyId: string; invoiceName: string; amount: string; startDate: string; months: number },
): Promise<DeferredRevenue> {
  const amount = new Decimal(input.amount);
  if (amount.lte(0) || input.months <= 0) {
    throw new KernelError("VALIDATION", "Số tiền và số tháng phân bổ phải dương");
  }
  const existing = await client.query(
    "SELECT id FROM deferred_revenue WHERE tenant_id=$1 AND invoice_name=$2",
    [tenantId, input.invoiceName]);
  if (existing.rows.length > 0) {
    throw new KernelError("CONFLICT", `Hóa đơn ${input.invoiceName} đã có lịch doanh thu chưa thực hiện`);
  }
  const r = await client.query<Row>(
    `INSERT INTO deferred_revenue (tenant_id, company_id, invoice_name, total_amount, start_date, months)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${COLS}`,
    [tenantId, input.companyId, input.invoiceName, amount.toFixed(4), input.startDate, input.months]);
  const revenueId = await accountId(client, tenantId, input.companyId, "5110");
  const deferredId = await accountId(client, tenantId, input.companyId, "3380");
  await postGL(client, tenantId, {
    companyId: input.companyId, postingDate: input.startDate,
    voucherType: "Deferred Revenue", voucherId: input.invoiceName,
  }, [
    { accountId: revenueId, debit: amount.toFixed(4) },
    { accountId: deferredId, credit: amount.toFixed(4) },
  ]);
  return toRecord(r.rows[0] as Row);
}

function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const total = (y * 12 + (m - 1)) + months;
  const year = Math.floor(total / 12); const month = (total % 12) + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const day = Math.min(d, lastDay);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export async function recognizeDeferredRevenue(
  client: PoolClient, tenantId: string,
  input: { companyId: string; upToDate: string },
): Promise<{ recognized: string; entries: number }> {
  const schedules = await client.query<Row>(
    `SELECT ${COLS} FROM deferred_revenue
     WHERE tenant_id=$1 AND company_id=$2 AND status='active' ORDER BY created_at FOR UPDATE`,
    [tenantId, input.companyId]);
  const revenueId = await accountId(client, tenantId, input.companyId, "5110");
  const deferredId = await accountId(client, tenantId, input.companyId, "3380");
  let recognized = new Decimal(0); let entries = 0;
  for (const schedule of schedules.rows) {
    const total = new Decimal(schedule.total_amount);
    const monthly = total.div(schedule.months).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
    let already = new Decimal(schedule.recognized_amount);
    for (let i = 0; i < schedule.months; i++) {
      const periodDate = addMonths(schedule.start_date, i);
      if (periodDate > input.upToDate) break;
      const period = periodDate.slice(0, 7);
      const amount = i === schedule.months - 1 ? total.minus(monthly.times(schedule.months - 1)) : monthly;
      const inserted = await client.query(
        `INSERT INTO deferred_revenue_entry (tenant_id, schedule_id, period, amount, posting_date)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT (tenant_id, schedule_id, period) DO NOTHING RETURNING id`,
        [tenantId, schedule.id, period, amount.toFixed(4), periodDate]);
      if (inserted.rows.length === 0) continue;
      await postGL(client, tenantId, {
        companyId: input.companyId, postingDate: periodDate,
        voucherType: "Deferred Revenue Recognition",
        voucherId: `${schedule.invoice_name}:${period}`,
      }, [
        { accountId: deferredId, debit: amount.toFixed(4) },
        { accountId: revenueId, credit: amount.toFixed(4) },
      ]);
      already = already.plus(amount);
      recognized = recognized.plus(amount);
      entries++;
    }
    await client.query(
      `UPDATE deferred_revenue SET recognized_amount=$3,
         status = CASE WHEN $3 >= total_amount THEN 'completed' ELSE status END
       WHERE tenant_id=$1 AND id=$2`,
      [tenantId, schedule.id, already.toFixed(4)]);
  }
  return { recognized: recognized.toFixed(4), entries };
}

export async function listDeferredRevenue(
  client: PoolClient, tenantId: string, companyId: string,
): Promise<DeferredRevenue[]> {
  const r = await client.query<Row>(
    `SELECT ${COLS} FROM deferred_revenue WHERE tenant_id=$1 AND company_id=$2 ORDER BY created_at`,
    [tenantId, companyId]);
  return r.rows.map(toRecord);
}
