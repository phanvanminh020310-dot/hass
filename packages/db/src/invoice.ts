import {
  calculateTaxes, Decimal, KernelError,
  type ChargeType, type TaxResult, type TaxRowInput,
} from "@hass/core";
import type { PoolClient } from "pg";
import { listChildren, syncChildren, type ChildRow } from "./child.js";
import { postGL, reverseGL } from "./gl.js";
import { resolveInvoiceItems } from "./invoice-pricing.js";
import { registerHooks, type DocumentRecord } from "./lifecycle.js";
import { getCustomer } from "./parties.js";
import { buildPaymentSchedule, getPaymentTermsRows } from "./payment-terms.js";
import { emitOutbox } from "./outbox.js";
import {
  assertInvoiceCancellable, cancelInvoiceLedger, postInvoiceLedger,
} from "./payment-ledger.js";
import { resolveInvoiceRate } from "./payment-queries.js";
export { createReturnInvoice } from "./invoice-return.js";
import { getTaxTemplate } from "./tax-templates.js";
import "./period.js";

import { buildInvoiceEntries, resolveInvoiceCompany, type InvoiceKind } from "./invoice-entries.js";
export type { InvoiceKind };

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
  rate: Decimal,
): Promise<void> {
  const { calculation } = comp;
  doc.data["net_total"] = calculation.netTotal;
  doc.data["total_taxes"] = calculation.totalTaxes;
  doc.data["grand_total"] = calculation.grandTotal;
  doc.data["exchange_rate"] = rate.toString();
  doc.data["base_grand_total"] = new Decimal(calculation.grandTotal)
    .times(rate).toDecimalPlaces(4).toString();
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

function hooksFor(kind: InvoiceKind) {
  return {
    validate: async (doc: DocumentRecord, client: PoolClient) => {
      await resolveInvoiceCompany(client, doc.tenantId, doc.data["company"]);
      if (!doc.data["posting_date"]) {
        throw new KernelError("VALIDATION", "Thiếu ngày hóa đơn", { posting_date: "Bắt buộc" });
      }
    },
    beforeSubmit: async (doc: DocumentRecord, client: PoolClient) => {
      const comp = await computeInvoice(client, doc.tenantId, doc);
      await buildInvoiceEntries(client, doc.tenantId, doc, kind, comp);
      const company = await resolveInvoiceCompany(client, doc.tenantId, doc.data["company"]);
      const rate = await resolveInvoiceRate(client, doc.tenantId, {
        currency: str(doc.data["currency"]) ?? company.defaultCurrency ?? "VND",
        companyCurrency: company.defaultCurrency,
        explicitRate: doc.data["exchange_rate"],
        postingDate: String(doc.data["posting_date"] ?? ""),
      });
      // M4-X2: chặn vượt hạn mức tín dụng khách (limit 0 = không giới hạn).
      if (kind === "Sales Invoice" && doc.data["is_return"] !== true) {
        const customer = await getCustomer(client, doc.tenantId, String(doc.data["customer"] ?? ""));
        const limit = new Decimal(customer?.creditLimit ?? "0");
        if (limit.gt(0)) {
          // Dư nợ từ payment ledger (nguồn sự thật M5-T01), không đọc field chiếu.
          const r = await client.query<{ total: string }>(
            `SELECT COALESCE(SUM(p.amount_in_company_currency),0)::text AS total
             FROM payment_ledger_entry p
             JOIN document d ON d.tenant_id=p.tenant_id
               AND d.doctype=p.against_voucher_type AND d.name=p.against_voucher_id
             WHERE p.tenant_id=$1 AND d.doctype='Sales Invoice' AND d.docstatus=1
               AND d.data->>'customer'=$2 AND d.id<>$3`,
            [doc.tenantId, customer?.name ?? "", doc.id]);
          const exposure = new Decimal(r.rows[0]?.total ?? "0")
            .plus(new Decimal(comp.calculation.grandTotal).times(rate));
          if (exposure.gt(limit)) {
            throw new KernelError("VALIDATION",
              `Vượt hạn mức tín dụng: dư nợ ${exposure.toString()} > hạn mức ${limit.toString()}`,
              { customer: "Vượt hạn mức tín dụng" });
          }
        }
      }
      await persistTotals(client, doc.tenantId, doc, comp, rate);
    },
    onSubmit: async (doc: DocumentRecord, client: PoolClient) => {
      const company = await resolveInvoiceCompany(client, doc.tenantId, doc.data["company"]);
      const comp = await computeInvoice(client, doc.tenantId, doc);
      const entries = await buildInvoiceEntries(client, doc.tenantId, doc, kind, comp);
      await postGL(client, doc.tenantId, {
        companyId: company.id, postingDate: String(doc.data["posting_date"] ?? ""),
        voucherType: kind, voucherId: doc.name,
      }, entries);
      // M5-T01: ghi sổ cái thanh toán cùng transaction; return ghi vào hóa đơn gốc.
      await postInvoiceLedger(client, doc.tenantId, {
        companyId: company.id, kind, name: doc.name,
        partyId: String(doc.data[kind === "Sales Invoice" ? "customer" : "supplier"] ?? ""),
        grandTotal: comp.calculation.grandTotal,
        grandTotalInCompanyCurrency: String(doc.data["base_grand_total"]
          ?? comp.calculation.grandTotal),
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
        grandTotalInCompanyCurrency: String(doc.data["base_grand_total"]
          ?? comp.calculation.grandTotal),
        postingDate: String(doc.data["posting_date"] ?? ""),
        isReturn: doc.data["is_return"] === true,
      });
    },
    beforeCancel: async (doc: DocumentRecord, client: PoolClient) => {
      await assertInvoiceCancellable(client, doc.tenantId, kind, doc.name);
    },
    onCancel: async (doc: DocumentRecord, client: PoolClient) => {
      const company = await resolveInvoiceCompany(client, doc.tenantId, doc.data["company"]);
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
