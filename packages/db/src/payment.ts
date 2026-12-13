import {
  allocatePayment, Decimal, KernelError, validateAllocations,
} from "@hass/core";
import {
  decField, listOutstandingInvoices, paymentTypeOf, resolvePaymentCompany, str,
  type PaymentCompany, type PaymentType,
} from "./payment-queries.js";
export * from "./payment-queries.js";
import type { PoolClient } from "pg";
import { findAccount, type AccountRecord } from "./accounts.js";
import { listChildren, syncChildren } from "./child.js";
import { postGL, reverseGL, type GLEntryInput } from "./gl.js";
import { registerHooks, type DocumentRecord } from "./lifecycle.js";
import { emitOutbox } from "./outbox.js";
import { getCustomer, getSupplier } from "./parties.js";
import {
  outstandingFor, postPaymentLedger, refreshInvoiceOutstanding,
  reversePaymentLedgerForVoucher,
} from "./payment-ledger.js";
import "./period.js";

export interface PaymentAllocation {
  voucherType: string; voucherId: string; allocated: string;
  outstanding: string; grandTotal: string; dueDate: string;
  currency: string; invoiceRate: Decimal;
}
export interface BuiltPayment {
  company: PaymentCompany; type: PaymentType; partyType: string; partyId: string;
  paidAmount: Decimal; receivedAmount: Decimal; rate: Decimal; currency: string;
  allocations: PaymentAllocation[]; totalAllocated: Decimal; unallocated: Decimal;
  entries: GLEntryInput[]; partyAccountId: string | null;
}

async function moneyAccount(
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
async function exchangeAccount(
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
const base = (amount: Decimal, rate: Decimal) => amount.times(rate).toDecimalPlaces(4);

/** Dựng + kiểm tra Payment Entry: phân bổ, GL, tỷ giá; khóa hóa đơn chống đua phân bổ. */
export async function buildPayment(
  client: PoolClient, tenantId: string, doc: DocumentRecord,
): Promise<BuiltPayment> {
  const company = await resolvePaymentCompany(client, tenantId, doc.data["company"]);
  const type = paymentTypeOf(doc);
  const paidAmount = decField(doc.data, "paid_amount");
  if (paidAmount.lte(0)) {
    throw new KernelError("VALIDATION", "Số tiền thanh toán phải lớn hơn 0",
      { paid_amount: "Phải > 0" });
  }
  const currency = str(doc.data["currency"]) ?? company.defaultCurrency ?? "VND";
  const rate = decField(doc.data, "exchange_rate");
  const exchangeRate = rate.gt(0) ? rate : new Decimal(1);
  const receivedRaw = decField(doc.data, "received_amount");
  const receivedAmount = receivedRaw.gt(0) ? receivedRaw : paidAmount;
  const entries: GLEntryInput[] = [];
  const addExchange = async (diff: Decimal) => {
    if (diff.abs().lte("0.0001")) return;
    const account = await exchangeAccount(client, tenantId, company.id);
    entries.push(diff.gt(0)
      ? { accountId: account.id, credit: diff.toString(), remarks: "Lãi chênh lệch tỷ giá" }
      : { accountId: account.id, debit: diff.abs().toString(), remarks: "Lỗ chênh lệch tỷ giá" });
  };
  if (type === "Internal Transfer") {
    const from = await moneyAccount(client, tenantId, company.id, str(doc.data["paid_from"]), "Tài khoản chi");
    const to = await moneyAccount(client, tenantId, company.id, str(doc.data["paid_to"]), "Tài khoản thu");
    if (from.id === to.id) {
      throw new KernelError("VALIDATION", "Chuyển nội bộ cần hai tài khoản tiền/ngân hàng khác nhau",
        { paid_to: "Trùng tài khoản chi" });
    }
    const paidBase = base(paidAmount, exchangeRate);
    const receivedBase = base(receivedAmount, exchangeRate);
    entries.push(
      { accountId: to.id, debit: receivedBase.toString(),
        debitInAccountCurrency: receivedAmount.toString(), accountCurrency: currency },
      { accountId: from.id, credit: paidBase.toString(),
        creditInAccountCurrency: paidAmount.toString(), accountCurrency: currency });
    await addExchange(receivedBase.minus(paidBase));
    return { company, type, partyType: "", partyId: "", paidAmount, receivedAmount,
      rate: exchangeRate, currency, allocations: [], totalAllocated: new Decimal(0),
      unallocated: new Decimal(0), entries, partyAccountId: null };
  }
  const partyType = str(doc.data["party_type"]) ?? (type === "Receive" ? "Customer" : "Supplier");
  const partyId = str(doc.data["party"]) ?? "";
  if (!partyId) throw new KernelError("VALIDATION", "Thiếu đối tác", { party: "Bắt buộc" });
  if ((type === "Receive") !== (partyType === "Customer")) {
    throw new KernelError("VALIDATION",
      "Thu tiền gắn Khách hàng, chi tiền gắn Nhà cung cấp", { party_type: partyType });
  }
  const party = partyType === "Customer"
    ? await getCustomer(client, tenantId, partyId)
    : await getSupplier(client, tenantId, partyId);
  if (!party) throw new KernelError("VALIDATION", `Đối tác không tồn tại: ${partyId}`, { party: "Không tồn tại" });
  const partyRef = partyType === "Customer"
    ? (party as { receivableAccount?: string | null }).receivableAccount
    : (party as { payableAccount?: string | null }).payableAccount;
  const partyFallback = partyType === "Customer" ? company.receivable : company.payable;
  const partyAccount = partyRef
    ? await findAccount(client, tenantId, company.id, partyRef)
    : partyFallback ? await findAccount(client, tenantId, company.id, partyFallback) : null;
  if (!partyAccount) {
    throw new KernelError("VALIDATION", "Chưa cấu hình tài khoản phải thu/phải trả mặc định",
      { account: "Receivable/Payable" });
  }
  // Phân bổ: tay theo references, hoặc tự động theo due_date (core M5-T02).
  const outstandingRows = await listOutstandingInvoices(client, tenantId,
    { companyId: company.id, partyType, partyId });
  const byName = new Map(outstandingRows.map((r) => [r.voucherId, r]));
  const refRows = await listChildren(client, tenantId, doc.id, "references");
  let wanted: { voucherId: string; allocated: string }[] = refRows
    .map((r) => ({ voucherId: String(r.data["reference_name"] ?? ""),
      allocated: String(r.data["allocated_amount"] ?? "0") }))
    .filter((r) => r.voucherId && new Decimal(r.allocated).gt(0));
  if (wanted.length === 0 && doc.data["allocate_automatically"] === true) {
    wanted = allocatePayment(paidAmount.toString(), outstandingRows).allocations
      .map((a) => ({ voucherId: a.voucherId, allocated: a.allocated }));
  }
  // Khóa các hóa đơn được phân bổ (thứ tự tên) để hai phiếu thu không đua vượt nợ.
  for (const name of [...wanted.map((w) => w.voucherId)].sort()) {
    await client.query(
      "SELECT id FROM document WHERE tenant_id=$1 AND name=$2 FOR UPDATE", [tenantId, name]);
  }
  const allocations: PaymentAllocation[] = [];
  for (const w of wanted) {
    const row = byName.get(w.voucherId);
    if (!row) {
      // Phân biệt hóa đơn của đối tác khác / đã hết nợ / không tồn tại.
      const exists = await client.query<{ data: Record<string, unknown>; docstatus: number }>(
        `SELECT data, docstatus FROM document WHERE tenant_id=$1 AND name=$2
           AND doctype IN ('Sales Invoice','Purchase Invoice')`, [tenantId, w.voucherId]);
      const found = exists.rows[0];
      const owner = found?.data[partyType === "Customer" ? "customer" : "supplier"];
      throw new KernelError("VALIDATION", !found
        ? `Hóa đơn không tồn tại: ${w.voucherId}`
        : owner !== partyId
          ? `Hóa đơn ${w.voucherId} thuộc đối tác khác (${String(owner ?? "")})`
          : `Hóa đơn ${w.voucherId} không còn số dư phải thu/trả`,
        { references: w.voucherId });
    }
    if (row.currency !== currency) {
      throw new KernelError("VALIDATION",
        `Hóa đơn ${w.voucherId} tiền tệ ${row.currency} khác tiền tệ thanh toán ${currency}`,
        { currency: row.currency });
    }
    const fresh = await outstandingFor(client, tenantId, row.voucherType, row.voucherId);
    allocations.push({ voucherType: row.voucherType, voucherId: row.voucherId,
      allocated: new Decimal(w.allocated).toString(), outstanding: fresh,
      grandTotal: row.grandTotal, dueDate: row.dueDate, currency: row.currency,
      invoiceRate: new Decimal(row.exchangeRate || "1") });
  }
  const check = validateAllocations(paidAmount.toString(), allocations);
  const totalAllocated = new Decimal(check.totalAllocated);
  const unallocated = new Decimal(check.unallocated);
  const money = type === "Receive"
    ? await moneyAccount(client, tenantId, company.id, str(doc.data["paid_to"]), "Tài khoản thu")
    : await moneyAccount(client, tenantId, company.id, str(doc.data["paid_from"]), "Tài khoản chi");
  const cashBase = base(paidAmount, exchangeRate);
  const allocatedBook = allocations.reduce(
    (s, a) => s.plus(base(new Decimal(a.allocated), a.invoiceRate)), new Decimal(0));
  const partyBase = allocatedBook.plus(base(unallocated, exchangeRate));
  const partyEntry: GLEntryInput = {
    accountId: partyAccount.id, partyType, partyId, against: partyId,
    debitInAccountCurrency: type === "Pay" ? paidAmount.toString() : "0",
    creditInAccountCurrency: type === "Receive" ? paidAmount.toString() : "0",
    accountCurrency: currency,
    ...(type === "Receive" ? { credit: partyBase.toString() } : { debit: partyBase.toString() }),
  };
  const moneyEntry: GLEntryInput = {
    accountId: money.id, accountCurrency: currency,
    ...(type === "Receive"
      ? { debit: cashBase.toString(), debitInAccountCurrency: paidAmount.toString() }
      : { credit: cashBase.toString(), creditInAccountCurrency: paidAmount.toString() }),
  };
  entries.push(moneyEntry, partyEntry);
  await addExchange(type === "Receive" ? cashBase.minus(partyBase) : partyBase.minus(cashBase));
  return { company, type, partyType, partyId, paidAmount, receivedAmount,
    rate: exchangeRate, currency, allocations, totalAllocated, unallocated,
    entries, partyAccountId: partyAccount.id };
}

async function persistPaymentProjection(
  client: PoolClient, tenantId: string, doc: DocumentRecord, built: BuiltPayment,
): Promise<void> {
  doc.data["total_allocated_amount"] = built.totalAllocated.toString();
  doc.data["unallocated_amount"] = built.unallocated.toString();
  doc.data["status"] = built.type === "Internal Transfer" ? "Chuyển tiền nội bộ"
    : built.unallocated.isZero() ? "Đã phân bổ hết"
    : built.totalAllocated.isZero() ? "Tạm ứng (chưa phân bổ)" : "Tạm ứng một phần";
  await client.query("UPDATE document SET data=$3 WHERE tenant_id=$1 AND id=$2",
    [tenantId, doc.id, JSON.stringify(doc.data)]);
  const existing = await listChildren(client, tenantId, doc.id, "references");
  const idByName = new Map(existing.map((r) => [String(r.data["reference_name"] ?? ""), r.id]));
  await syncChildren(client, tenantId, doc.id, "references", built.allocations.map((a) => ({
    ...(idByName.get(a.voucherId) ? { id: idByName.get(a.voucherId) as string } : {}),
    data: { reference_doctype: a.voucherType, reference_name: a.voucherId,
      due_date: a.dueDate, total_amount: a.grandTotal,
      outstanding_amount: a.outstanding, allocated_amount: a.allocated },
  })));
}

/** Controller Payment Entry: GL + payment ledger cùng transaction (P4). */
export function registerPaymentHooks(): void {
  registerHooks("Payment Entry", {
    validate: async (doc, client) => {
      await resolvePaymentCompany(client, doc.tenantId, doc.data["company"]);
      if (!doc.data["posting_date"]) {
        throw new KernelError("VALIDATION", "Thiếu ngày thanh toán", { posting_date: "Bắt buộc" });
      }
      paymentTypeOf(doc);
    },
    beforeSubmit: async (doc, client) => {
      const built = await buildPayment(client, doc.tenantId, doc);
      await persistPaymentProjection(client, doc.tenantId, doc, built);
    },
    onSubmit: async (doc, client) => {
      const built = await buildPayment(client, doc.tenantId, doc);
      const postingDate = String(doc.data["posting_date"] ?? "");
      await postGL(client, doc.tenantId, {
        companyId: built.company.id, postingDate,
        voucherType: "Payment Entry", voucherId: doc.name,
      }, built.entries);
      await postPaymentLedger(client, doc.tenantId, built.allocations.map((a) => ({
        companyId: built.company.id, partyType: built.partyType, partyId: built.partyId,
        voucherType: "Payment Entry", voucherId: doc.name,
        againstVoucherType: a.voucherType, againstVoucherId: a.voucherId,
        amount: new Decimal(a.allocated).negated().toString(),
        amountInCompanyCurrency: base(new Decimal(a.allocated), a.invoiceRate).negated().toString(),
        currency: a.currency, dueDate: a.dueDate, postingDate,
        ...(built.partyAccountId ? { accountId: built.partyAccountId } : {}),
      })));
      for (const a of built.allocations) {
        await refreshInvoiceOutstanding(client, doc.tenantId, a.voucherType, a.voucherId);
      }
      await emitOutbox(client, doc.tenantId, "payment.submitted", {
        name: doc.name, paymentType: built.type, party: built.partyId,
        paidAmount: built.paidAmount.toString(),
        totalAllocated: built.totalAllocated.toString(),
        unallocated: built.unallocated.toString(), postingDate,
      });
    },
    onCancel: async (doc, client) => {
      const company = await resolvePaymentCompany(client, doc.tenantId, doc.data["company"]);
      const postingDate = String(doc.data["posting_date"] ?? "");
      await reverseGL(client, doc.tenantId, {
        companyId: company.id, postingDate,
        voucherType: "Payment Entry", voucherId: doc.name,
      }, postingDate);
      const affected = await reversePaymentLedgerForVoucher(
        client, doc.tenantId, "Payment Entry", doc.name, postingDate);
      for (const a of affected) {
        await refreshInvoiceOutstanding(client, doc.tenantId, a.againstVoucherType, a.againstVoucherId);
      }
      doc.data["status"] = "Đã hủy";
      await client.query("UPDATE document SET data=$3 WHERE tenant_id=$1 AND id=$2",
        [doc.tenantId, doc.id, JSON.stringify(doc.data)]);
      await emitOutbox(client, doc.tenantId, "payment.cancelled", { name: doc.name });
    },
  });
}
