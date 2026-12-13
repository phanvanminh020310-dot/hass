import {
  calculateTaxes, Decimal, KernelError,
  type ChargeType, type TaxResult, type TaxRowInput,
} from "@hass/core";
import type { PoolClient } from "pg";
import { findAccount } from "./accounts.js";
import { listChildren, syncChildren, type ChildRow } from "./child.js";
import { postGL, reverseGL, type GLEntryInput } from "./gl.js";
import { getItem } from "./items.js";
import { resolveInvoiceItems } from "./invoice-pricing.js";
import { registerHooks, type DocumentRecord } from "./lifecycle.js";
import { getCustomer, getSupplier } from "./parties.js";
import { buildPaymentSchedule, getPaymentTermsRows } from "./payment-terms.js";
import { emitOutbox } from "./outbox.js";
import {
  assertInvoiceCancellable, cancelInvoiceLedger, postInvoiceLedger,
} from "./payment-ledger.js";
export { createReturnInvoice } from "./invoice-return.js";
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
  const items = await resolveInvoiceItems(client, tenantId, doc, itemRows);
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
    data: { ...row.data, rate: calculation.items[i]?.rate ?? row.data["rate"],
      amount: calculation.items[i]?.amount ?? "0",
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
      // M4-X2: chặn vượt hạn mức tín dụng khách (limit 0 = không giới hạn).
      if (kind === "Sales Invoice" && doc.data["is_return"] !== true) {
        const customer = await getCustomer(client, doc.tenantId, String(doc.data["customer"] ?? ""));
        const limit = new Decimal(customer?.creditLimit ?? "0");
        if (limit.gt(0)) {
          // Dư nợ từ payment ledger (nguồn sự thật M5-T01), không đọc field chiếu.
          const r = await client.query<{ total: string }>(
            `SELECT COALESCE(SUM(p.amount),0)::text AS total
             FROM payment_ledger_entry p
             JOIN document d ON d.tenant_id=p.tenant_id
               AND d.doctype=p.against_voucher_type AND d.name=p.against_voucher_id
             WHERE p.tenant_id=$1 AND d.doctype='Sales Invoice' AND d.docstatus=1
               AND d.data->>'customer'=$2 AND d.id<>$3`,
            [doc.tenantId, customer?.name ?? "", doc.id]);
          const exposure = new Decimal(r.rows[0]?.total ?? "0")
            .plus(new Decimal(comp.calculation.grandTotal));
          if (exposure.gt(limit)) {
            throw new KernelError("VALIDATION",
              `Vượt hạn mức tín dụng: dư nợ ${exposure.toString()} > hạn mức ${limit.toString()}`,
              { customer: "Vượt hạn mức tín dụng" });
          }
        }
      }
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
      // M5-T01: ghi sổ cái thanh toán cùng transaction; return ghi vào hóa đơn gốc.
      await postInvoiceLedger(client, doc.tenantId, {
        companyId: company.id, kind, name: doc.name,
        partyId: String(doc.data[kind === "Sales Invoice" ? "customer" : "supplier"] ?? ""),
        grandTotal: comp.calculation.grandTotal,
        currency: str(doc.data["currency"]) ?? "VND",
        dueDate: str(doc.data["due_date"]) ?? String(doc.data["posting_date"] ?? ""),
        postingDate: String(doc.data["posting_date"] ?? ""),
        isReturn: doc.data["is_return"] === true,
        ...(str(doc.data["return_against"]) !== undefined
          ? { returnAgainst: str(doc.data["return_against"]) as string } : {}),
      });
      // M4-X2: e-invoice hook — nhà cung cấp HĐĐT (M10-T06) nghe event này.
      await emitOutbox(client, doc.tenantId, "invoice.submitted", {
        kind, name: doc.name,
        party: String(doc.data[kind === "Sales Invoice" ? "customer" : "supplier"] ?? ""),
        grandTotal: comp.calculation.grandTotal,
        postingDate: String(doc.data["posting_date"] ?? ""),
        isReturn: doc.data["is_return"] === true,
      });
    },
    beforeCancel: async (doc: DocumentRecord, client: PoolClient) => {
      await assertInvoiceCancellable(client, doc.tenantId, kind, doc.name);
    },
    onCancel: async (doc: DocumentRecord, client: PoolClient) => {
      const company = await resolveCompany(client, doc.tenantId, doc.data["company"]);
      await reverseGL(client, doc.tenantId, {
        companyId: company.id, postingDate: String(doc.data["posting_date"] ?? ""),
        voucherType: kind, voucherId: doc.name,
      }, String(doc.data["posting_date"] ?? ""));
      await cancelInvoiceLedger(client, doc.tenantId, kind, doc.name,
        String(doc.data["posting_date"] ?? ""));
      await emitOutbox(client, doc.tenantId, "invoice.cancelled", { kind, name: doc.name });
    },
  };
}

/** Controller hóa đơn bán/mua: totals server, GL cùng transaction (P1/P4). */
export function registerInvoiceHooks(): void {
  registerHooks("Sales Invoice", hooksFor("Sales Invoice"));
  registerHooks("Purchase Invoice", hooksFor("Purchase Invoice"));
}
