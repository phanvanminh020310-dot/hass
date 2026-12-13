import {
  calculateTaxes, Decimal, KernelError,
  type ChargeType, type TaxItemInput, type TaxResult, type TaxRowInput,
} from "@hass/core";
import type { PoolClient } from "pg";
import { findAccount } from "./accounts.js";
import { listChildren, syncChildren, type ChildRow } from "./child.js";
import { postGL, reverseGL, type GLEntryInput } from "./gl.js";
import { getItem } from "./items.js";
import { createDocument, getDocument, registerHooks, type DocumentRecord } from "./lifecycle.js";
import { purchaseInvoiceDef, salesInvoiceDef } from "@hass/meta";
import { getCustomer, getSupplier } from "./parties.js";
import { buildPaymentSchedule, getPaymentTermsRows } from "./payment-terms.js";
import { getTaxTemplate } from "./tax-templates.js";
import "./period.js";

export type InvoiceKind = "Sales Invoice" | "Purchase Invoice";

interface CompanyDefaults {
  id: string; receivable: string | null; payable: string | null;
  income: string | null; expense: string | null; tax: string | null;
}
async function resolveCompany(
  client: PoolClient, tenantId: string, ref: unknown,
): Promise<CompanyDefaults> {
  if (typeof ref !== "string" || !ref) {
    throw new KernelError("VALIDATION", "Thiếu công ty", { company: "Bắt buộc" });
  }
  const r = await client.query<{
    id: string; default_receivable_account_id: string | null;
    default_payable_account_id: string | null; default_income_account_id: string | null;
    default_expense_account_id: string | null; default_tax_account_id: string | null;
  }>(`SELECT id, default_receivable_account_id, default_payable_account_id,
        default_income_account_id, default_expense_account_id, default_tax_account_id
      FROM company WHERE tenant_id=$1 AND (name=$2 OR abbr=$2 OR id::text=$2) LIMIT 1`,
    [tenantId, ref]);
  const row = r.rows[0];
  if (!row) throw new KernelError("VALIDATION", `Công ty không tồn tại: ${ref}`, { company: "Không tồn tại" });
  return { id: row.id, receivable: row.default_receivable_account_id,
    payable: row.default_payable_account_id, income: row.default_income_account_id,
    expense: row.default_expense_account_id, tax: row.default_tax_account_id };
}

const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
function decStr(v: unknown, fallback = "0"): string {
  if (v === undefined || v === null || v === "") return fallback;
  try { return new Decimal(String(v)).toString(); } catch {
    throw new KernelError("VALIDATION", `Giá trị số không hợp lệ: ${String(v)}`);
  }
}

export interface InvoiceComputation {
  calculation: TaxResult; itemRows: ChildRow[]; taxRows: ChildRow[];
  taxInputs: TaxRowInput[];
}

/** Tính totals hóa đơn ở server (P1): dòng hàng + dòng thuế/template → tax engine. */
export async function computeInvoice(
  client: PoolClient, tenantId: string, doc: DocumentRecord,
): Promise<InvoiceComputation> {
  const itemRows = await listChildren(client, tenantId, doc.id, "items");
  if (itemRows.length === 0) {
    throw new KernelError("VALIDATION", "Hóa đơn cần ít nhất 1 dòng hàng", { items: "Tối thiểu 1 dòng" });
  }
  let taxRows = await listChildren(client, tenantId, doc.id, "taxes");
  if (taxRows.length === 0 && str(doc.data["tax_template"])) {
    const template = await getTaxTemplate(client, tenantId, String(doc.data["tax_template"]));
    await syncChildren(client, tenantId, doc.id, "taxes", template.rows.map((row) => ({
      data: {
        charge_type: row.chargeType, rate: String(row.rate ?? "0"),
        tax_amount: String(row.amount ?? "0"),
        ...(row.rowId ? { row_id: row.rowId } : {}),
        ...(row.accountHead ? { account_head: row.accountHead } : {}),
        ...(row.description ? { description: row.description } : {}),
        included_in_print_rate: row.includedInPrintRate ?? false,
        add_deduct: row.addDeduct ?? "Add",
      },
    })));
    taxRows = await listChildren(client, tenantId, doc.id, "taxes");
  }
  const items: TaxItemInput[] = itemRows.map((row) => ({
    qty: decStr(row.data["qty"]), rate: decStr(row.data["rate"]),
    ...(str(row.data["discount_percent"]) ? { discountPercent: decStr(row.data["discount_percent"]) } : {}),
  }));
  const taxInputs: TaxRowInput[] = taxRows.map((row) => {
    const accountHead = str(row.data["account_head"]);
    const description = str(row.data["description"]);
    return {
      chargeType: (str(row.data["charge_type"]) ?? "ON_NET_TOTAL") as ChargeType,
      rate: decStr(row.data["rate"]),
      amount: decStr(row.data["tax_amount"]),
      ...(typeof row.data["row_id"] === "number" ? { rowId: row.data["row_id"] } : {}),
      ...(accountHead ? { accountHead } : {}),
      ...(description ? { description } : {}),
      includedInPrintRate: row.data["included_in_print_rate"] === true,
      addDeduct: row.data["add_deduct"] === "Deduct" ? "Deduct" as const : "Add" as const,
    };
  });
  const calculation = calculateTaxes({
    items, taxes: taxInputs, precision: 2,
    ...(str(doc.data["discount_amount"]) ? { discountAmount: decStr(doc.data["discount_amount"]) } : {}),
  });
  return { calculation, itemRows, taxRows, taxInputs };
}

async function persistTotals(
  client: PoolClient, tenantId: string, doc: DocumentRecord, comp: InvoiceComputation,
): Promise<void> {
  const { calculation } = comp;
  doc.data["net_total"] = calculation.netTotal;
  doc.data["total_taxes"] = calculation.totalTaxes;
  doc.data["grand_total"] = calculation.grandTotal;
  doc.data["outstanding_amount"] = calculation.grandTotal;
  doc.data["status"] = "Chưa thanh toán";
  const termsName = str(doc.data["payment_terms_template"]);
  if (termsName) {
    const rows = await getPaymentTermsRows(client, tenantId, termsName);
    if (rows.length === 0) {
      throw new KernelError("VALIDATION", `Không tìm thấy điều khoản thanh toán: ${termsName}`,
        { payment_terms_template: termsName });
    }
    doc.data["payment_schedule"] = buildPaymentSchedule(
      rows, calculation.grandTotal, String(doc.data["posting_date"] ?? ""));
  }
  await client.query("UPDATE document SET data=$3 WHERE tenant_id=$1 AND id=$2",
    [tenantId, doc.id, JSON.stringify(doc.data)]);
  await syncChildren(client, tenantId, doc.id, "items", comp.itemRows.map((row, i) => ({
    id: row.id,
    data: { ...row.data, amount: calculation.items[i]?.amount ?? "0",
      net_amount: calculation.items[i]?.netAmount ?? "0" },
  })));
  await syncChildren(client, tenantId, doc.id, "taxes", comp.taxRows.map((row, i) => ({
    id: row.id,
    data: { ...row.data, tax_amount: calculation.taxes[i]?.amount ?? "0" },
  })));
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
async function buildEntries(
  client: PoolClient, tenantId: string, doc: DocumentRecord,
  kind: InvoiceKind, comp: InvoiceComputation,
): Promise<GLEntryInput[]> {
  const company = await resolveCompany(client, tenantId, doc.data["company"]);
  const isSales = kind === "Sales Invoice";
  const partyName = String(doc.data[isSales ? "customer" : "supplier"] ?? "");
  const signed = new Map<string, Decimal>();
  const add = (account: string, debitSigned: Decimal) => {
    signed.set(account, (signed.get(account) ?? new Decimal(0)).plus(debitSigned));
  };
  const grand = new Decimal(comp.calculation.grandTotal);
  if (isSales) {
    const customer = await getCustomer(client, tenantId, partyName);
    if (!customer) throw new KernelError("VALIDATION", `Khách hàng không tồn tại: ${partyName}`, { customer: "Không tồn tại" });
    add(await accountId(client, tenantId, company.id, customer.receivableAccount ?? undefined,
      company.receivable, "Phải thu khách hàng"), grand);
  } else {
    const supplier = await getSupplier(client, tenantId, partyName);
    if (!supplier) throw new KernelError("VALIDATION", `Nhà cung cấp không tồn tại: ${partyName}`, { supplier: "Không tồn tại" });
    add(await accountId(client, tenantId, company.id, supplier.payableAccount ?? undefined,
      company.payable, "Phải trả người bán"), grand.negated());
  }
  for (const [i, row] of comp.itemRows.entries()) {
    const itemCode = str(row.data["item_code"]);
    const item = itemCode ? await getItem(client, tenantId, itemCode) : null;
    const ref = isSales
      ? str(row.data["income_account"]) ?? item?.incomeAccount ?? undefined
      : str(row.data["expense_account"]) ?? item?.expenseAccount ?? undefined;
    const id = await accountId(client, tenantId, company.id, ref,
      isSales ? company.income : company.expense,
      isSales ? "Doanh thu" : "Chi phí/Hàng hóa");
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
  const partyAccount = isSales
    ? await accountId(client, tenantId, company.id,
        (await getCustomer(client, tenantId, partyName))?.receivableAccount ?? undefined,
        company.receivable, "Phải thu khách hàng")
    : await accountId(client, tenantId, company.id,
        (await getSupplier(client, tenantId, partyName))?.payableAccount ?? undefined,
        company.payable, "Phải trả người bán");
  const entries: GLEntryInput[] = [];
  for (const [account, value] of signed) {
    if (value.isZero()) continue;
    entries.push({
      accountId: account,
      ...(value.gt(0) ? { debit: value.toString() } : { credit: value.abs().toString() }),
      ...(account === partyAccount ? { partyType, partyId: partyName } : {}),
      against: partyName,
    });
  }
  return entries;
}

/** Trả hàng: cộng grand_total (âm) vào outstanding hóa đơn gốc; hủy thì trừ lại. */
async function adjustOriginalOutstanding(
  client: PoolClient, tenantId: string, doc: DocumentRecord, sign: 1 | -1,
): Promise<void> {
  if (doc.data["is_return"] !== true) return;
  const against = str(doc.data["return_against"]);
  if (!against) return;
  const r = await client.query<{ id: string; data: Record<string, unknown> }>(
    "SELECT id, data FROM document WHERE tenant_id=$1 AND doctype=$2 AND name=$3 FOR UPDATE",
    [tenantId, doc.doctype, against]);
  const original = r.rows[0];
  if (!original) return;
  const current = new Decimal(decStr(original.data["outstanding_amount"]));
  const grand = new Decimal(decStr(doc.data["grand_total"]));
  const next = sign === 1 ? current.plus(grand) : current.minus(grand);
  original.data["outstanding_amount"] = next.toString();
  original.data["status"] = next.isZero() ? "Đã thanh toán" : "Chưa thanh toán";
  await client.query("UPDATE document SET data=$3 WHERE tenant_id=$1 AND id=$2",
    [tenantId, original.id, JSON.stringify(original.data)]);
}

function hooksFor(kind: InvoiceKind) {
  return {
    validate: async (doc: DocumentRecord, client: PoolClient) => {
      await resolveCompany(client, doc.tenantId, doc.data["company"]);
      if (!doc.data["posting_date"]) {
        throw new KernelError("VALIDATION", "Thiếu ngày hóa đơn", { posting_date: "Bắt buộc" });
      }
    },
    beforeSubmit: async (doc: DocumentRecord, client: PoolClient) => {
      const comp = await computeInvoice(client, doc.tenantId, doc);
      await buildEntries(client, doc.tenantId, doc, kind, comp);
      await persistTotals(client, doc.tenantId, doc, comp);
    },
    onSubmit: async (doc: DocumentRecord, client: PoolClient) => {
      const company = await resolveCompany(client, doc.tenantId, doc.data["company"]);
      const comp = await computeInvoice(client, doc.tenantId, doc);
      const entries = await buildEntries(client, doc.tenantId, doc, kind, comp);
      await postGL(client, doc.tenantId, {
        companyId: company.id, postingDate: String(doc.data["posting_date"] ?? ""),
        voucherType: kind, voucherId: doc.name,
      }, entries);
      await adjustOriginalOutstanding(client, doc.tenantId, doc, 1);
    },
    onCancel: async (doc: DocumentRecord, client: PoolClient) => {
      const company = await resolveCompany(client, doc.tenantId, doc.data["company"]);
      await reverseGL(client, doc.tenantId, {
        companyId: company.id, postingDate: String(doc.data["posting_date"] ?? ""),
        voucherType: kind, voucherId: doc.name,
      }, String(doc.data["posting_date"] ?? ""));
      await adjustOriginalOutstanding(client, doc.tenantId, doc, -1);
    },
  };
}

/** Controller hóa đơn bán/mua: totals server, GL cùng transaction (P1/P4). */
export function registerInvoiceHooks(): void {
  registerHooks("Sales Invoice", hooksFor("Sales Invoice"));
  registerHooks("Purchase Invoice", hooksFor("Purchase Invoice"));
}

/** Tạo credit/debit note từ hóa đơn gốc đã ghi sổ: sao chép dòng, qty âm (M4-T07). */
export async function createReturnInvoice(
  client: PoolClient, tenantId: string, kind: InvoiceKind,
  originalId: string, ownerId: string, postingDate?: string,
): Promise<DocumentRecord> {
  const original = await getDocument(client, tenantId, originalId);
  if (original.doctype !== kind) {
    throw new KernelError("VALIDATION", "Hóa đơn gốc không đúng loại", { return_against: kind });
  }
  if (original.docstatus !== 1) {
    throw new KernelError("DOCSTATUS_INVALID", "Chỉ trả hàng cho hóa đơn đã ghi sổ");
  }
  const def = kind === "Sales Invoice" ? salesInvoiceDef : purchaseInvoiceDef;
  const data: Record<string, unknown> = {
    ...original.data,
    is_return: true,
    return_against: original.name,
    posting_date: postingDate ?? original.data["posting_date"],
    status: "Nháp",
  };
  delete data["net_total"]; delete data["total_taxes"];
  delete data["grand_total"]; delete data["outstanding_amount"];
  const created = await createDocument(client, tenantId, def, data, ownerId);
  const items = await listChildren(client, tenantId, original.id, "items");
  await syncChildren(client, tenantId, created.id, "items", items.map((row) => ({
    data: { ...row.data, qty: new Decimal(decStr(row.data["qty"])).negated().toString() },
  })));
  const taxes = await listChildren(client, tenantId, original.id, "taxes");
  await syncChildren(client, tenantId, created.id, "taxes", taxes.map((row) => ({
    data: { ...row.data },
  })));
  return created;
}
