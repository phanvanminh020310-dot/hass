import { Decimal, KernelError, validateAllocations } from "@hass/core";
import type { PoolClient } from "pg";
import { findAccount } from "./accounts.js";
import { syncChildren } from "./child.js";
import { postGL, type GLEntryInput } from "./gl.js";
import { getDocument, type DocumentRecord } from "./lifecycle.js";
import { getCustomer, getSupplier } from "./parties.js";
import {
  outstandingFor, postPaymentLedger, refreshInvoiceOutstanding,
} from "./payment-ledger.js";
import {
  decField, listOutstandingInvoices, paymentTypeOf, resolvePaymentCompany, str,
} from "./payment-queries.js";
import "./period.js";

/**
 * Tạm ứng + đối soát phân bổ về sau (M5-T04): mọi thay đổi là entry mới trên
 * payment ledger (reconcile âm, unreconcile dương đảo), không sửa ledger cũ.
 */
export interface PaymentAllocationState {
  paymentName: string; paidAmount: string;
  totalAllocated: string; unallocated: string;
  allocations: { voucherType: string; voucherId: string; allocated: string }[];
}

/** Trạng thái phân bổ ròng của một Payment Entry đọc từ ledger. */
export async function paymentAllocationState(
  client: PoolClient, tenantId: string, paymentName: string,
): Promise<PaymentAllocationState> {
  const doc = await client.query<{ data: Record<string, unknown> }>(
    `SELECT data FROM document WHERE tenant_id=$1 AND doctype='Payment Entry' AND name=$2`,
    [tenantId, paymentName]);
  const paid = decField(doc.rows[0]?.data ?? {}, "paid_amount")
    .plus(decField(doc.rows[0]?.data ?? {}, "write_off_amount"))
    .plus(decField(doc.rows[0]?.data ?? {}, "deduction_amount"));
  const r = await client.query<{
    against_voucher_type: string; against_voucher_id: string; total: string;
  }>(
    `SELECT against_voucher_type, against_voucher_id, SUM(amount)::text AS total
     FROM payment_ledger_entry
     WHERE tenant_id=$1 AND voucher_type='Payment Entry' AND voucher_id=$2
     GROUP BY against_voucher_type, against_voucher_id
     HAVING SUM(amount) <> 0 ORDER BY against_voucher_id`,
    [tenantId, paymentName]);
  const allocations = r.rows.map((row) => ({
    voucherType: row.against_voucher_type, voucherId: row.against_voucher_id,
    allocated: new Decimal(row.total).negated().toString(),
  }));
  const totalAllocated = allocations.reduce(
    (s, a) => s.plus(a.allocated), new Decimal(0));
  return {
    paymentName, paidAmount: paid.toString(),
    totalAllocated: totalAllocated.toString(),
    unallocated: paid.minus(totalAllocated).toString(), allocations,
  };
}

export interface UnallocatedPayment {
  id: string; name: string; paymentType: string; partyType: string; partyId: string;
  postingDate: string; paidAmount: string; totalAllocated: string; unallocated: string;
  currency: string;
}
/** Danh sách phiếu thu/chi còn tạm ứng chưa phân bổ của đối tác. */
export async function listUnallocatedPayments(
  client: PoolClient, tenantId: string,
  input: { companyId: string; partyType: string; partyId: string },
): Promise<UnallocatedPayment[]> {
  const company = await resolvePaymentCompany(client, tenantId, input.companyId);
  const r = await client.query<{ id: string; name: string; data: Record<string, unknown> }>(
    `SELECT id, name, data FROM document
     WHERE tenant_id=$1 AND doctype='Payment Entry' AND docstatus=1
       AND data->>'company'=$2 AND data->>'party_type'=$3 AND data->>'party'=$4
       AND data->>'payment_type' IN ('Receive','Pay')
     ORDER BY data->>'posting_date', name`,
    [tenantId, company.name, input.partyType, input.partyId]);
  const result: UnallocatedPayment[] = [];
  for (const row of r.rows) {
    const state = await paymentAllocationState(client, tenantId, row.name);
    if (new Decimal(state.unallocated).lte(0)) continue;
    result.push({
      id: row.id, name: row.name,
      paymentType: String(row.data["payment_type"] ?? ""),
      partyType: input.partyType, partyId: input.partyId,
      postingDate: String(row.data["posting_date"] ?? ""),
      paidAmount: state.paidAmount, totalAllocated: state.totalAllocated,
      unallocated: state.unallocated,
      currency: str(row.data["currency"]) ?? "VND",
    });
  }
  return result;
}

async function refreshPaymentProjection(
  client: PoolClient, tenantId: string, doc: DocumentRecord,
): Promise<PaymentAllocationState> {
  const state = await paymentAllocationState(client, tenantId, doc.name);
  doc.data["total_allocated_amount"] = state.totalAllocated;
  doc.data["unallocated_amount"] = state.unallocated;
  doc.data["status"] = new Decimal(state.unallocated).isZero() ? "Đã phân bổ hết"
    : new Decimal(state.totalAllocated).isZero() ? "Tạm ứng (chưa phân bổ)"
    : "Tạm ứng một phần";
  await client.query("UPDATE document SET data=$3 WHERE tenant_id=$1 AND id=$2",
    [tenantId, doc.id, JSON.stringify(doc.data)]);
  // Đồng bộ dòng reference theo phân bổ ròng hiện tại.
  const rows = [];
  for (const a of state.allocations) {
    const inv = await client.query<{ data: Record<string, unknown> }>(
      "SELECT data FROM document WHERE tenant_id=$1 AND doctype=$2 AND name=$3",
      [tenantId, a.voucherType, a.voucherId]);
    rows.push({ data: {
      reference_doctype: a.voucherType, reference_name: a.voucherId,
      due_date: str(inv.rows[0]?.data["due_date"]) ?? "",
      total_amount: String(inv.rows[0]?.data["grand_total"] ?? "0"),
      outstanding_amount: await outstandingFor(client, tenantId, a.voucherType, a.voucherId),
      allocated_amount: a.allocated,
    } });
  }
  await syncChildren(client, tenantId, doc.id, "references", rows);
  return state;
}

interface ReconcileInput {
  paymentId: string; postingDate: string;
  allocations: { referenceName: string; allocatedAmount: string }[];
}

async function loadPayment(
  client: PoolClient, tenantId: string, paymentId: string,
): Promise<DocumentRecord> {
  await client.query("SELECT id FROM document WHERE tenant_id=$1 AND id=$2 FOR UPDATE",
    [tenantId, paymentId]);
  const doc = await getDocument(client, tenantId, paymentId);
  if (doc.doctype !== "Payment Entry") {
    throw new KernelError("VALIDATION", "Chứng từ không phải Payment Entry");
  }
  if (doc.docstatus !== 1) {
    throw new KernelError("DOCSTATUS_INVALID",
      "Chỉ đối soát được phiếu thu/chi đã ghi sổ");
  }
  if (paymentTypeOf(doc) === "Internal Transfer") {
    throw new KernelError("VALIDATION", "Chuyển tiền nội bộ không có phân bổ công nợ");
  }
  return doc;
}

/** Điều chỉnh GL chênh lệch tỷ giá khi phân bổ/hủy phân bổ (chi tiết M5-T05). */
async function postExchangeAdjustment(
  client: PoolClient, tenantId: string, doc: DocumentRecord,
  input: { companyId: string; partyType: string; partyId: string;
    diff: Decimal; postingDate: string },
): Promise<void> {
  if (input.diff.abs().lte("0.0001")) return;
  const company = await resolvePaymentCompany(client, tenantId, input.companyId);
  const party = input.partyType === "Customer"
    ? await getCustomer(client, tenantId, input.partyId)
    : await getSupplier(client, tenantId, input.partyId);
  const partyRef = input.partyType === "Customer"
    ? (party as { receivableAccount?: string | null } | null)?.receivableAccount
    : (party as { payableAccount?: string | null } | null)?.payableAccount;
  const partyFallback = input.partyType === "Customer" ? company.receivable : company.payable;
  const partyAccountId = partyRef
    ? (await findAccount(client, tenantId, company.id, partyRef)).id : partyFallback;
  const fx = await client.query<{ id: string }>(
    `SELECT id FROM account WHERE tenant_id=$1 AND company_id=$2 AND NOT is_group
       AND (account_type='Exchange Gain/Loss' OR account_number='5150') ORDER BY path LIMIT 1`,
    [tenantId, company.id]);
  if (!partyAccountId || !fx.rows[0]) {
    throw new KernelError("VALIDATION",
      "Chưa cấu hình tài khoản phải thu/trả hoặc Chênh lệch tỷ giá (5150)",
      { account: "Exchange Gain/Loss" });
  }
  // Receive: diff>0 lãi → Dr Phải thu / Cr Lãi tỷ giá. Pay: diff>0 lỗ → Dr Lỗ / Cr Phải trả.
  const partyDebit = paymentTypeOf(doc) === "Receive" ? input.diff : input.diff.negated();
  const entries: GLEntryInput[] = [
    { accountId: partyAccountId, partyType: input.partyType, partyId: input.partyId,
      ...(partyDebit.gt(0) ? { debit: partyDebit.toString() }
        : { credit: partyDebit.abs().toString() }),
      remarks: "Điều chỉnh tỷ giá khi phân bổ thanh toán" },
    { accountId: fx.rows[0].id,
      ...(partyDebit.gt(0) ? { credit: partyDebit.toString() }
        : { debit: partyDebit.abs().toString() }),
      remarks: "Chênh lệch tỷ giá khi phân bổ thanh toán" },
  ];
  await postGL(client, tenantId, {
    companyId: company.id, postingDate: input.postingDate,
    voucherType: "Payment Entry", voucherId: doc.name,
  }, entries);
}

async function applyAllocations(
  client: PoolClient, tenantId: string, input: ReconcileInput, sign: 1 | -1,
): Promise<PaymentAllocationState> {
  const doc = await loadPayment(client, tenantId, input.paymentId);
  const company = await resolvePaymentCompany(client, tenantId, doc.data["company"]);
  const partyType = str(doc.data["party_type"]) ?? "Customer";
  const partyId = str(doc.data["party"]) ?? "";
  const payRate = decField(doc.data, "exchange_rate");
  const rate = payRate.gt(0) ? payRate : new Decimal(1);
  const state = await paymentAllocationState(client, tenantId, doc.name);
  const outstandingRows = await listOutstandingInvoices(client, tenantId,
    { companyId: company.id, partyType, partyId });
  const byName = new Map(outstandingRows.map((r) => [r.voucherId, r]));
  const netByName = new Map(state.allocations.map((a) => [a.voucherId, a]));
  for (const name of [...input.allocations.map((a) => a.referenceName)].sort()) {
    await client.query("SELECT id FROM document WHERE tenant_id=$1 AND name=$2 FOR UPDATE",
      [tenantId, name]);
  }
  let totalDiff = new Decimal(0);
  const ledgerEntries = [];
  for (const alloc of input.allocations) {
    const amount = new Decimal(alloc.allocatedAmount);
    if (amount.lte(0)) {
      throw new KernelError("VALIDATION", "Số tiền phân bổ phải lớn hơn 0",
        { references: alloc.referenceName });
    }
    if (sign === 1) {
      const row = byName.get(alloc.referenceName);
      if (!row) {
        throw new KernelError("VALIDATION",
          `Hóa đơn ${alloc.referenceName} không còn số dư hoặc thuộc đối tác khác`,
          { references: alloc.referenceName });
      }
      const fresh = await outstandingFor(client, tenantId, row.voucherType, row.voucherId);
      validateAllocations(state.unallocated,
        [{ voucherId: row.voucherId, allocated: amount.toString(), outstanding: fresh }]);
      const invoiceRate = new Decimal(row.exchangeRate || "1");
      totalDiff = totalDiff.plus(amount.times(rate.minus(invoiceRate)).toDecimalPlaces(4));
      ledgerEntries.push({
        companyId: company.id, partyType, partyId,
        voucherType: "Payment Entry", voucherId: doc.name,
        againstVoucherType: row.voucherType, againstVoucherId: row.voucherId,
        amount: amount.negated().toString(),
        amountInCompanyCurrency: amount.times(invoiceRate).toDecimalPlaces(4).negated().toString(),
        currency: row.currency, dueDate: row.dueDate, postingDate: input.postingDate,
        remarks: "Đối soát tạm ứng vào hóa đơn",
      });
    } else {
      const net = netByName.get(alloc.referenceName);
      if (!net || amount.gt(net.allocated)) {
        throw new KernelError("VALIDATION",
          `Hủy phân bổ ${amount.toString()} vượt phần đã phân bổ ${net?.allocated ?? "0"} của ${alloc.referenceName}`,
          { references: alloc.referenceName });
      }
      const inv = await client.query<{ data: Record<string, unknown> }>(
        "SELECT data FROM document WHERE tenant_id=$1 AND doctype=$2 AND name=$3",
        [tenantId, net.voucherType, net.voucherId]);
      const invoiceRate = new Decimal(String(inv.rows[0]?.data["exchange_rate"] ?? "1") || "1");
      totalDiff = totalDiff.minus(amount.times(rate.minus(invoiceRate)).toDecimalPlaces(4));
      ledgerEntries.push({
        companyId: company.id, partyType, partyId,
        voucherType: "Payment Entry", voucherId: doc.name,
        againstVoucherType: net.voucherType, againstVoucherId: net.voucherId,
        amount: amount.toString(),
        amountInCompanyCurrency: amount.times(invoiceRate).toDecimalPlaces(4).toString(),
        currency: str(inv.rows[0]?.data["currency"]) ?? "VND",
        dueDate: str(inv.rows[0]?.data["due_date"]) ?? input.postingDate,
        postingDate: input.postingDate,
        remarks: "Hủy đối soát phân bổ (entry đảo)",
      });
    }
  }
  if (sign === 1) {
    const sum = input.allocations.reduce(
      (s, a) => s.plus(a.allocatedAmount), new Decimal(0));
    if (sum.gt(state.unallocated)) {
      throw new KernelError("VALIDATION",
        `Tổng phân bổ ${sum.toString()} vượt tạm ứng chưa phân bổ ${state.unallocated}`,
        { unallocated_amount: state.unallocated });
    }
  }
  await postPaymentLedger(client, tenantId, ledgerEntries);
  await postExchangeAdjustment(client, tenantId, doc, {
    companyId: company.id, partyType, partyId,
    diff: totalDiff, postingDate: input.postingDate,
  });
  for (const e of ledgerEntries) {
    await refreshInvoiceOutstanding(client, tenantId, e.againstVoucherType, e.againstVoucherId);
  }
  return refreshPaymentProjection(client, tenantId, doc);
}

/** Phân bổ tạm ứng vào hóa đơn về sau (reconcile). */
export function reconcilePayment(
  client: PoolClient, tenantId: string, input: ReconcileInput,
): Promise<PaymentAllocationState> {
  return applyAllocations(client, tenantId, input, 1);
}
/** Hủy phân bổ từng phần bằng entry đảo (unreconcile). */
export function unreconcilePayment(
  client: PoolClient, tenantId: string, input: ReconcileInput,
): Promise<PaymentAllocationState> {
  return applyAllocations(client, tenantId, input, -1);
}
