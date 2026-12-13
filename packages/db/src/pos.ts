import { calculateTaxes, Decimal, KernelError, type ChargeType } from "@hass/core";
import type { PoolClient } from "pg";
import { findAccount } from "./accounts.js";
import { listChildren, syncChildren } from "./child.js";
import { postGL, reverseGL, type GLEntryInput } from "./gl.js";
import { resolveInvoiceCompany } from "./invoice-entries.js";
import {
  registerHooks, type DocumentRecord,
} from "./lifecycle.js";
import { emitOutbox } from "./outbox.js";
import { getCustomer } from "./parties.js";
import {
  postPaymentLedger, reversePaymentLedgerForVoucher,
} from "./payment-ledger.js";
import { parseSerialNos, postStockDetailed } from "./stock-batch.js";
import {
  accountOrDefault, cancelStockVoucher, postingDatetimeOf,
  resolveItemRef, resolveStockCompany, resolveWarehouseRef, setDocProjection,
} from "./stock-entry.js";

/**
 * POS (M7-X1 parity): bán tại quầy — một chứng từ ghi doanh thu/thuế,
 * xuất kho giá vốn, thu tiền đối trừ phải thu, payment ledger cùng
 * transaction. Đóng ca đối soát tiền mặt kỳ vọng vs đếm thực tế.
 */
const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 ? v : undefined;
const decStr = (v: unknown): string =>
  typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) ? v : "0";

async function submitPosInvoice(
  doc: DocumentRecord, client: PoolClient,
): Promise<void> {
  const tenantId = doc.tenantId;
  const company = await resolveStockCompany(client, tenantId, doc.data["company"]);
  const invoiceCompany = await resolveInvoiceCompany(
    client, tenantId, doc.data["company"]);
  const customerName = str(doc.data["customer"]) ?? "";
  if (!(await getCustomer(client, tenantId, customerName))) {
    throw new KernelError("VALIDATION",
      `Khách hàng không tồn tại: ${customerName}`, { customer: customerName });
  }
  const lines = await listChildren(client, tenantId, doc.id, "items");
  if (lines.length === 0) {
    throw new KernelError("VALIDATION", "Hóa đơn POS chưa có dòng hàng",
      { items: "Bắt buộc" });
  }
  const taxRows = await listChildren(client, tenantId, doc.id, "taxes");
  const calculation = calculateTaxes({
    items: lines.map((row) => ({
      qty: decStr(row.data["qty"]), rate: decStr(row.data["rate"]),
    })),
    taxes: taxRows.map((row) => ({
      chargeType: (str(row.data["charge_type"]) ?? "ON_NET_TOTAL") as ChargeType,
      rate: decStr(row.data["rate"]), amount: decStr(row.data["tax_amount"]),
      includedInPrintRate: row.data["included_in_print_rate"] === true,
      addDeduct: row.data["add_deduct"] === "Deduct" ? "Deduct" as const : "Add" as const,
    })),
    precision: 2,
  });
  const payments = await listChildren(client, tenantId, doc.id, "payments");
  const paid = payments.reduce(
    (sum, row) => sum.plus(decStr(row.data["amount"])), new Decimal(0));
  const grand = new Decimal(calculation.grandTotal);
  if (paid.gt(grand)) {
    throw new KernelError("VALIDATION",
      `Tiền thu tại quầy ${paid.toString()} vượt tổng hóa đơn ${grand.toString()}`,
      { payments: "Vượt tổng hóa đơn" });
  }
  const date = str(doc.data["posting_date"]) as string;
  const receivable = invoiceCompany.receivable;
  const income = invoiceCompany.income;
  const taxAccount = invoiceCompany.tax;
  if (!receivable || !income || (taxRows.length > 0 && !taxAccount)) {
    throw new KernelError("VALIDATION",
      "Chưa cấu hình tài khoản mặc định phải thu/doanh thu/thuế cho công ty",
      { company: "Thiếu tài khoản mặc định" });
  }
  const entries: GLEntryInput[] = [
    { accountId: receivable, debit: grand.toString(),
      partyType: "Customer", partyId: customerName, against: customerName },
    { accountId: income, credit: calculation.netTotal, against: customerName },
  ];
  for (const [i, tax] of calculation.taxes.entries()) {
    const ref = str(taxRows[i]?.data["account_head"]);
    const accountId = ref
      ? (await findAccount(client, tenantId, company.id, ref)).id
      : taxAccount as string;
    if (new Decimal(tax.amount).gt(0)) {
      entries.push({ accountId, credit: tax.amount, against: customerName });
    }
  }
  for (const row of payments) {
    const amount = new Decimal(decStr(row.data["amount"]));
    if (amount.lte(0)) continue;
    const ref = str(row.data["account"])
      ?? (str(row.data["mode_of_payment"]) === "Tiền mặt" ? "1110" : "1120");
    const accountId = (await findAccount(client, tenantId, company.id, ref)).id;
    entries.push({ accountId, debit: amount.toString(), against: customerName });
    entries.push({ accountId: receivable, credit: amount.toString(),
      partyType: "Customer", partyId: customerName, against: customerName });
  }
  await postGL(client, tenantId, {
    companyId: company.id, postingDate: date,
    voucherType: "POS Invoice", voucherId: doc.name,
  }, entries);
  // Xuất kho giá vốn thực tế từng dòng.
  const stockAccount = await accountOrDefault(client, tenantId, company.id,
    undefined, company.stock, "Hàng tồn kho (Stock In Hand)");
  const cogs = await accountOrDefault(client, tenantId, company.id,
    undefined, company.cogs, "Giá vốn hàng bán (COGS)");
  const results: { id: string; data: Record<string, unknown> }[] = [];
  for (const [i, row] of lines.entries()) {
    const item = await resolveItemRef(client, tenantId, row.data["item_code"]);
    const qty = new Decimal(decStr(row.data["qty"]));
    const warehouse = await resolveWarehouseRef(client, tenantId, company.id,
      row.data["warehouse"] ?? doc.data["warehouse"], "Kho bán");
    const result = await postStockDetailed(client, tenantId, {
      companyId: company.id, itemId: item.id, warehouseId: warehouse.id,
      actualQty: qty.negated().toString(),
      postingDatetime: postingDatetimeOf(doc), postingDate: date,
      voucherType: "POS Invoice", voucherId: doc.name, voucherLineId: row.id,
      ...(str(row.data["batch_no"]) !== undefined
        ? { batchNo: str(row.data["batch_no"]) as string } : {}),
      serialNos: parseSerialNos(row.data["serial_no"]),
      counterAccountId: cogs, stockAccountId: stockAccount,
      remarks: `POS Invoice ${doc.name} - ${customerName}`,
    });
    results.push({ id: row.id, data: { ...row.data,
      amount: calculation.items[i]?.amount ?? "0",
      valuation_rate: result.valuationRate } });
  }
  await syncChildren(client, tenantId, doc.id, "items", results);
  await postPaymentLedger(client, tenantId, [
    { companyId: company.id, partyType: "Customer", partyId: customerName,
      voucherType: "POS Invoice", voucherId: doc.name,
      againstVoucherType: "POS Invoice", againstVoucherId: doc.name,
      amount: grand.toString(), postingDate: date, dueDate: date },
    ...(paid.gt(0) ? [{ companyId: company.id, partyType: "Customer",
      partyId: customerName, voucherType: "POS Invoice", voucherId: doc.name,
      againstVoucherType: "POS Invoice", againstVoucherId: doc.name,
      amount: paid.negated().toString(), postingDate: date, dueDate: date,
      remarks: "Thu tiền tại quầy" }] : []),
  ]);
  await setDocProjection(client, doc, {
    status: paid.gte(grand) ? "Đã thanh toán" : "Thanh toán một phần",
    total_amount: calculation.netTotal, grand_total: calculation.grandTotal,
    paid_amount: paid.toString(),
    outstanding_amount: grand.minus(paid).toString(),
  });
  await emitOutbox(client, tenantId, "pos_invoice.submitted", {
    name: doc.name, customer: customerName,
    grandTotal: calculation.grandTotal, paidAmount: paid.toString(),
  });
}

async function submitPosClosing(
  doc: DocumentRecord, client: PoolClient,
): Promise<void> {
  const tenantId = doc.tenantId;
  const company = await resolveStockCompany(client, tenantId, doc.data["company"]);
  const profile = str(doc.data["pos_profile"]) ?? "";
  const start = str(doc.data["period_start"]) ?? "";
  const end = str(doc.data["period_end"]) ?? "";
  const r = await client.query<{ data: Record<string, unknown> }>(
    `SELECT data FROM document
     WHERE tenant_id=$1 AND doctype='POS Invoice' AND docstatus=1
       AND data->>'company'=$2 AND data->>'pos_profile'=$3
       AND data->>'posting_date' BETWEEN $4 AND $5`,
    [tenantId, str(doc.data["company"]) ?? "", profile, start, end]);
  let totalSales = new Decimal(0);
  // Tiền mặt kỳ vọng = Σ dòng thanh toán Tiền mặt của POS Invoice trong ca.
  const cash = await client.query<{ total: string }>(
    `SELECT COALESCE(SUM((c.data->>'amount')::numeric),0)::text AS total
     FROM document_child c
     JOIN document d ON d.tenant_id=c.tenant_id AND d.id=c.parent_id
     WHERE c.tenant_id=$1 AND c.fieldname='payments' AND d.doctype='POS Invoice'
       AND d.docstatus=1 AND d.data->>'company'=$2 AND d.data->>'pos_profile'=$3
       AND d.data->>'posting_date' BETWEEN $4 AND $5
       AND c.data->>'mode_of_payment'='Tiền mặt'`,
    [tenantId, str(doc.data["company"]) ?? "", profile, start, end]);
  for (const row of r.rows) totalSales = totalSales.plus(decStr(row.data["grand_total"]));
  const expected = new Decimal(cash.rows[0]?.total ?? "0");
  const counted = new Decimal(decStr(doc.data["counted_cash"]));
  const difference = counted.minus(expected);
  if (!difference.isZero()) {
    const cashAccount = (await findAccount(client, tenantId, company.id,
      str(doc.data["cash_account"]) ?? "1110")).id;
    const adjustment = await accountOrDefault(client, tenantId, company.id,
      undefined, company.adjustment, "Điều chỉnh kho/tiền mặt");
    await postGL(client, tenantId, {
      companyId: company.id,
      postingDate: str(doc.data["posting_date"]) as string,
      voucherType: "POS Closing Entry", voucherId: doc.name,
    }, difference.gt(0)
      ? [{ accountId: cashAccount, debit: difference.toString() },
         { accountId: adjustment, credit: difference.toString() }]
      : [{ accountId: adjustment, debit: difference.abs().toString() },
         { accountId: cashAccount, credit: difference.abs().toString() }]);
  }
  await setDocProjection(client, doc, {
    status: "Đã đóng ca", expected_cash: expected.toString(),
    cash_difference: difference.toString(),
    total_sales: totalSales.toString(), invoice_count: r.rows.length,
  });
  await emitOutbox(client, tenantId, "pos_closing.submitted", {
    name: doc.name, profile, totalSales: totalSales.toString(),
    cashDifference: difference.toString(),
  });
}

export function registerPosHooks(): void {
  registerHooks("POS Invoice", {
    validate: async (doc, client) => {
      await resolveStockCompany(client, doc.tenantId, doc.data["company"]);
      if (!str(doc.data["posting_date"])) {
        throw new KernelError("VALIDATION", "Thiếu ngày bán",
          { posting_date: "Bắt buộc" });
      }
    },
    onSubmit: submitPosInvoice,
    onCancel: async (doc, client) => {
      const company = await resolveStockCompany(
        client, doc.tenantId, doc.data["company"]);
      const date = str(doc.data["posting_date"]) as string;
      await cancelStockVoucher(client, doc.tenantId, "POS Invoice", doc.name);
      await reverseGL(client, doc.tenantId, {
        companyId: company.id, postingDate: date,
        voucherType: "POS Invoice", voucherId: doc.name,
      }, date);
      await reversePaymentLedgerForVoucher(
        client, doc.tenantId, "POS Invoice", doc.name, date);
      await setDocProjection(client, doc, { status: "Đã hủy" });
    },
  });
  registerHooks("POS Closing Entry", {
    validate: async (doc, client) => {
      await resolveStockCompany(client, doc.tenantId, doc.data["company"]);
    },
    onSubmit: submitPosClosing,
    onCancel: async (doc, client) => {
      const company = await resolveStockCompany(
        client, doc.tenantId, doc.data["company"]);
      const date = str(doc.data["posting_date"]) as string;
      await reverseGL(client, doc.tenantId, {
        companyId: company.id, postingDate: date,
        voucherType: "POS Closing Entry", voucherId: doc.name,
      }, date);
      await setDocProjection(client, doc, { status: "Đã hủy" });
    },
  });
}
