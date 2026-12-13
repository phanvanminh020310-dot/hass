import { Decimal, KernelError } from "@hass/core";
import type { PoolClient } from "pg";
import type { DocumentRecord } from "./lifecycle.js";
import { findAccount, type AccountRecord } from "./accounts.js";

/** Truy vấn phục vụ thanh toán: công ty, hóa đơn còn nợ từ payment ledger. */
export type PaymentType = "Receive" | "Pay" | "Internal Transfer";
export interface PaymentCompany {
  id: string; name: string; defaultCurrency: string | null;
  receivable: string | null; payable: string | null;
}
export async function resolvePaymentCompany(
  client: PoolClient, tenantId: string, ref: unknown,
): Promise<PaymentCompany> {
  if (typeof ref !== "string" || !ref) {
    throw new KernelError("VALIDATION", "Thiếu công ty", { company: "Bắt buộc" });
  }
  const r = await client.query<{
    id: string; name: string; default_currency: string | null;
    default_receivable_account_id: string | null; default_payable_account_id: string | null;
  }>(`SELECT id, name, default_currency, default_receivable_account_id,
        default_payable_account_id FROM company
      WHERE tenant_id=$1 AND (name=$2 OR abbr=$2 OR id::text=$2) LIMIT 1`, [tenantId, ref]);
  const row = r.rows[0];
  if (!row) throw new KernelError("VALIDATION", `Công ty không tồn tại: ${ref}`, { company: "Không tồn tại" });
  return { id: row.id, name: row.name, defaultCurrency: row.default_currency,
    receivable: row.default_receivable_account_id, payable: row.default_payable_account_id };
}
export const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
export function decField(data: Record<string, unknown>, key: string): Decimal {
  const v = data[key];
  if (v === undefined || v === null || v === "") return new Decimal(0);
  try { return new Decimal(String(v)); } catch {
    throw new KernelError("VALIDATION", `Giá trị số không hợp lệ: ${key}`, { [key]: "Không phải số" });
  }
}
export function paymentTypeOf(doc: DocumentRecord): PaymentType {
  const raw = String(doc.data["payment_type"] ?? "Receive").toLowerCase();
  if (raw === "receive" || raw === "thu") return "Receive";
  if (raw === "pay" || raw === "chi") return "Pay";
  if (raw === "internal transfer" || raw === "transfer" || raw === "chuyển nội bộ") {
    return "Internal Transfer";
  }
  throw new KernelError("VALIDATION", `Loại thanh toán không hợp lệ: ${raw}`,
    { payment_type: "Receive/Pay/Internal Transfer" });
}

export interface OutstandingInvoiceRow {
  voucherType: string; voucherId: string; outstanding: string;
  dueDate: string; postingDate: string; grandTotal: string;
  currency: string; exchangeRate: string; partyType: string; partyId: string;
}
/** Hóa đơn còn nợ của đối tác, outstanding đọc từ payment ledger (M5-T01). */
export async function listOutstandingInvoices(
  client: PoolClient, tenantId: string,
  input: { companyId: string; partyType: string; partyId: string },
): Promise<OutstandingInvoiceRow[]> {
  const doctype = input.partyType === "Customer" ? "Sales Invoice" : "Purchase Invoice";
  const partyField = input.partyType === "Customer" ? "customer" : "supplier";
  const r = await client.query<{
    name: string; data: Record<string, unknown>; outstanding: string;
  }>(
    `SELECT d.name, d.data, COALESCE(SUM(p.amount),0)::text AS outstanding
     FROM document d
     JOIN company c ON c.id=$2 AND c.tenant_id=d.tenant_id AND c.name=d.data->>'company'
     LEFT JOIN payment_ledger_entry p ON p.tenant_id=d.tenant_id
       AND p.against_voucher_type=d.doctype AND p.against_voucher_id=d.name
     WHERE d.tenant_id=$1 AND d.doctype=$3 AND d.docstatus=1 AND d.data->>$4=$5
     GROUP BY d.id, d.name, d.data
     HAVING COALESCE(SUM(p.amount),0) > 0
     ORDER BY COALESCE(NULLIF(d.data->>'due_date',''), d.data->>'posting_date'),
       d.data->>'posting_date', d.name`,
    [tenantId, input.companyId, doctype, partyField, input.partyId]);
  return r.rows.map((row) => ({
    voucherType: doctype, voucherId: row.name,
    outstanding: new Decimal(row.outstanding).toString(),
    dueDate: str(row.data["due_date"]) ?? String(row.data["posting_date"] ?? ""),
    postingDate: String(row.data["posting_date"] ?? ""),
    grandTotal: String(row.data["grand_total"] ?? "0"),
    currency: str(row.data["currency"]) ?? "VND",
    exchangeRate: String(row.data["exchange_rate"] ?? "1"),
    partyType: input.partyType, partyId: input.partyId,
  }));
}


/** Tỷ giá ghi sổ hóa đơn: nhập tay thắng, trống thì lấy bảng tỷ giá, cùng tiền tệ = 1. */
export async function resolveInvoiceRate(
  client: PoolClient, tenantId: string,
  input: { currency: string; companyCurrency: string | null;
    explicitRate: unknown; postingDate: string },
): Promise<Decimal> {
  const companyCurrency = input.companyCurrency ?? "VND";
  if (input.currency === companyCurrency) return new Decimal(1);
  const explicit = decField({ exchange_rate: input.explicitRate }, "exchange_rate");
  if (explicit.gt(0)) return explicit;
  const { getExchangeRate } = await import("./accounting-master.js");
  return new Decimal(await getExchangeRate(
    client, tenantId, input.currency, companyCurrency, input.postingDate));
}

export async function moneyAccount(
  client: PoolClient, tenantId: string, companyId: string,
  ref: string | undefined, label: string,
): Promise<AccountRecord> {
  let account: AccountRecord | undefined;
  if (ref) {
    account = await findAccount(client, tenantId, companyId, ref);
  } else {
    const r = await client.query<{ id: string }>(
      `SELECT id FROM account WHERE tenant_id=$1 AND company_id=$2 AND NOT is_group
         AND account_type IN ('Cash','Bank') ORDER BY account_type DESC, path LIMIT 1`,
      [tenantId, companyId]);
    if (r.rows[0]) account = await findAccount(client, tenantId, companyId, r.rows[0].id);
  }
  if (!account) throw new KernelError("VALIDATION", `Chưa cấu hình ${label}`, { account: label });
  if (account.accountType !== "Cash" && account.accountType !== "Bank") {
    throw new KernelError("VALIDATION",
      `${label} phải là tài khoản Tiền mặt/Ngân hàng (Cash/Bank), hiện là ${account.accountNumber}`,
      { account: "Không phải Cash/Bank" });
  }
  return account;
}
export async function exchangeAccount(
  client: PoolClient, tenantId: string, companyId: string,
): Promise<AccountRecord> {
  const r = await client.query<{ id: string }>(
    `SELECT id FROM account WHERE tenant_id=$1 AND company_id=$2 AND NOT is_group
       AND (account_type='Exchange Gain/Loss' OR account_number='5150')
     ORDER BY path LIMIT 1`, [tenantId, companyId]);
  if (!r.rows[0]) {
    throw new KernelError("VALIDATION",
      "Chưa cấu hình tài khoản Chênh lệch tỷ giá (5150) cho công ty",
      { account: "Exchange Gain/Loss" });
  }
  return findAccount(client, tenantId, companyId, r.rows[0].id);
}
