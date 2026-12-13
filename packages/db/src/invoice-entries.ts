import { Decimal, KernelError } from "@hass/core";
import type { PoolClient } from "pg";
import { findAccount } from "./accounts.js";
import type { ChildRow } from "./child.js";
import type { GLEntryInput } from "./gl.js";
import { getItem } from "./items.js";
import type { DocumentRecord } from "./lifecycle.js";
import { getCustomer, getSupplier } from "./parties.js";
import { resolveInvoiceRate } from "./payment-queries.js";

const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
export type InvoiceKind = "Sales Invoice" | "Purchase Invoice";
export interface InvoiceEntriesComputation {
  calculation: { grandTotal: string; items: { netAmount: string }[]; taxes: { amount: string }[] };
  itemRows: ChildRow[];
  taxInputs: { accountHead?: string }[];
}

export interface InvoiceCompanyDefaults {
  id: string; receivable: string | null; payable: string | null;
  income: string | null; expense: string | null; tax: string | null;
  srbnb: string | null;
  defaultCurrency: string | null;
}
export async function resolveInvoiceCompany(
  client: PoolClient, tenantId: string, ref: unknown,
): Promise<InvoiceCompanyDefaults> {
  if (typeof ref !== "string" || !ref) {
    throw new KernelError("VALIDATION", "Thiếu công ty", { company: "Bắt buộc" });
  }
  const r = await client.query<{
    id: string; default_receivable_account_id: string | null;
    default_payable_account_id: string | null; default_income_account_id: string | null;
    default_expense_account_id: string | null; default_tax_account_id: string | null;
    srbnb_account_id: string | null;
    default_currency: string | null;
  }>(`SELECT id, default_receivable_account_id, default_payable_account_id,
        default_income_account_id, default_expense_account_id, default_tax_account_id,
        default_currency, srbnb_account_id
      FROM company WHERE tenant_id=$1 AND (name=$2 OR abbr=$2 OR id::text=$2) LIMIT 1`,
    [tenantId, ref]);
  const row = r.rows[0];
  if (!row) throw new KernelError("VALIDATION", `Công ty không tồn tại: ${ref}`, { company: "Không tồn tại" });
  return { id: row.id, receivable: row.default_receivable_account_id,
    payable: row.default_payable_account_id, income: row.default_income_account_id,
    expense: row.default_expense_account_id, tax: row.default_tax_account_id,
    defaultCurrency: row.default_currency, srbnb: row.srbnb_account_id };
}

async function accountId(
  client: PoolClient, tenantId: string, companyId: string,
  ref: string | undefined, fallbackId: string | null, label: string,
): Promise<string> {
  if (ref) return (await findAccount(client, tenantId, companyId, ref)).id;
  if (fallbackId) return fallbackId;
  throw new KernelError("VALIDATION", `Chưa cấu hình tài khoản mặc định: ${label}`, { account: label });
}

/** Bút toán hóa đơn: bán Dr Receivable/Cr Income/Cr Tax; mua Dr Expense/Dr Tax/Cr Payable. */
export async function buildInvoiceEntries(
  client: PoolClient, tenantId: string, doc: DocumentRecord,
  kind: InvoiceKind, comp: InvoiceEntriesComputation,
): Promise<GLEntryInput[]> {
  const company = await resolveInvoiceCompany(client, tenantId, doc.data["company"]);
  const isSales = kind === "Sales Invoice";
  const partyName = String(doc.data[isSales ? "customer" : "supplier"] ?? "");
  const currency = str(doc.data["currency"]) ?? company.defaultCurrency ?? "VND";
  const rate = await resolveInvoiceRate(client, tenantId, {
    currency, companyCurrency: company.defaultCurrency,
    explicitRate: doc.data["exchange_rate"],
    postingDate: String(doc.data["posting_date"] ?? ""),
  });
  const signed = new Map<string, Decimal>();
  const signedOriginal = new Map<string, Decimal>();
  const add = (account: string, debitSignedOriginal: Decimal) => {
    signedOriginal.set(account,
      (signedOriginal.get(account) ?? new Decimal(0)).plus(debitSignedOriginal));
    signed.set(account, (signed.get(account) ?? new Decimal(0))
      .plus(debitSignedOriginal.times(rate).toDecimalPlaces(4)));
  };
  const grand = new Decimal(comp.calculation.grandTotal);
  const party = isSales
    ? await getCustomer(client, tenantId, partyName)
    : await getSupplier(client, tenantId, partyName);
  if (!party) {
    const label = isSales ? "Khách hàng" : "Nhà cung cấp";
    throw new KernelError("VALIDATION", `${label} không tồn tại: ${partyName}`,
      { [isSales ? "customer" : "supplier"]: "Không tồn tại" });
  }
  const partyAccountRef = isSales
    ? (party as { receivableAccount?: string | null }).receivableAccount
    : (party as { payableAccount?: string | null }).payableAccount;
  const partyAccount = await accountId(client, tenantId, company.id,
    partyAccountRef ?? undefined,
    isSales ? company.receivable : company.payable,
    isSales ? "Phải thu khách hàng" : "Phải trả người bán");
  add(partyAccount, isSales ? grand : grand.negated());
  for (const [i, row] of comp.itemRows.entries()) {
    const itemCode = str(row.data["item_code"]);
    const item = itemCode ? await getItem(client, tenantId, itemCode) : null;
    const ref = isSales
      ? str(row.data["income_account"]) ?? item?.incomeAccount ?? undefined
      : str(row.data["expense_account"]) ?? item?.expenseAccount ?? undefined;
    // PI kế thừa PR/PO: ghi Nợ SRBNB để đối trừ phiếu nhập (M7-T04),
    // trừ khi dòng chỉ định TK chi phí riêng (dropship → COGS).
    const fromReceipt = !isSales && !str(row.data["expense_account"])
      && ["Purchase Receipt", "Purchase Order"]
        .includes(str(row.data["source_doctype"]) ?? "");
    const id = await accountId(client, tenantId, company.id,
      fromReceipt ? undefined : ref,
      isSales ? company.income : fromReceipt ? company.srbnb : company.expense,
      isSales ? "Doanh thu" : fromReceipt ? "Hàng nhận chưa có hóa đơn (SRBNB)"
        : "Chi phí/Hàng hóa");
    const net = new Decimal(comp.calculation.items[i]?.netAmount ?? "0");
    add(id, isSales ? net.negated() : net);
  }
  for (const [i, tax] of comp.calculation.taxes.entries()) {
    const id = await accountId(client, tenantId, company.id,
      comp.taxInputs[i]?.accountHead, company.tax, "Thuế");
    const amount = new Decimal(tax.amount);
    add(id, isSales ? amount.negated() : amount);
  }
  const partyType = isSales ? "Customer" : "Supplier";
  const entries: GLEntryInput[] = [];
  for (const [account, value] of signed) {
    if (value.isZero()) continue;
    const original = signedOriginal.get(account) ?? new Decimal(0);
    entries.push({
      accountId: account,
      ...(value.gt(0) ? { debit: value.toString() } : { credit: value.abs().toString() }),
      debitInAccountCurrency: original.gt(0) ? original.toString() : "0",
      creditInAccountCurrency: original.lt(0) ? original.abs().toString() : "0",
      accountCurrency: currency,
      ...(account === partyAccount ? { partyType, partyId: partyName } : {}),
      against: partyName,
    });
  }
  return entries;
}

