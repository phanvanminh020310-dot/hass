import { Decimal, KernelError } from "@hass/core";
import type { PoolClient } from "pg";

/**
 * Sổ cái thanh toán (§4.8, ADR-010): append-only, outstanding là bản chiếu
 * Outstanding(hóa đơn) = Σ amount theo against_voucher.
 * Dấu: hóa đơn +grand_total; phân bổ thanh toán âm; return ghi âm vào gốc.
 */
export interface PaymentLedgerEntryInput {
  companyId: string; partyType: string; partyId: string;
  voucherType: string; voucherId: string;
  againstVoucherType: string; againstVoucherId: string;
  amount: string; amountInCompanyCurrency?: string;
  currency?: string; dueDate?: string; postingDate: string;
  accountId?: string; reversesEntryId?: string; remarks?: string;
}
export interface PaymentLedgerEntry {
  id: string; companyId: string; partyType: string; partyId: string;
  voucherType: string; voucherId: string;
  againstVoucherType: string; againstVoucherId: string;
  amount: string; amountInCompanyCurrency: string; currency: string;
  dueDate: string | null; postingDate: string;
  accountId: string | null; reversesEntryId: string | null; remarks: string | null;
}
interface Row {
  id: string; company_id: string; party_type: string; party_id: string;
  voucher_type: string; voucher_id: string;
  against_voucher_type: string; against_voucher_id: string;
  amount: string; amount_in_company_currency: string; currency: string;
  due_date: string | null; posting_date: string;
  account_id: string | null; reverses_entry_id: string | null; remarks: string | null;
}
const COLS = `id, company_id, party_type, party_id, voucher_type, voucher_id,
  against_voucher_type, against_voucher_id, amount::text,
  amount_in_company_currency::text, currency, due_date::text, posting_date::text,
  account_id, reverses_entry_id, remarks`;
function toRecord(r: Row): PaymentLedgerEntry {
  return {
    id: r.id, companyId: r.company_id, partyType: r.party_type, partyId: r.party_id,
    voucherType: r.voucher_type, voucherId: r.voucher_id,
    againstVoucherType: r.against_voucher_type, againstVoucherId: r.against_voucher_id,
    amount: r.amount, amountInCompanyCurrency: r.amount_in_company_currency,
    currency: r.currency, dueDate: r.due_date, postingDate: r.posting_date,
    accountId: r.account_id, reversesEntryId: r.reverses_entry_id, remarks: r.remarks,
  };
}

/** Ghi entry vào sổ cái thanh toán trong transaction của caller (P4); bỏ entry 0. */
export async function postPaymentLedger(
  client: PoolClient, tenantId: string, entries: PaymentLedgerEntryInput[],
): Promise<PaymentLedgerEntry[]> {
  const inserted: PaymentLedgerEntry[] = [];
  for (const e of entries) {
    if (new Decimal(e.amount).isZero()) continue;
    const r = await client.query<Row>(
      `INSERT INTO payment_ledger_entry (tenant_id, company_id, party_type, party_id,
         voucher_type, voucher_id, against_voucher_type, against_voucher_id, amount,
         amount_in_company_currency, currency, due_date, posting_date, account_id,
         reverses_entry_id, remarks)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
       RETURNING ${COLS}`,
      [tenantId, e.companyId, e.partyType, e.partyId, e.voucherType, e.voucherId,
       e.againstVoucherType, e.againstVoucherId, e.amount,
       e.amountInCompanyCurrency ?? e.amount, e.currency ?? "VND",
       e.dueDate ?? null, e.postingDate, e.accountId ?? null,
       e.reversesEntryId ?? null, e.remarks ?? null]);
    inserted.push(toRecord(r.rows[0] as Row));
  }
  return inserted;
}

export async function listPaymentLedger(
  client: PoolClient, tenantId: string,
  filter: { againstVoucherType?: string; againstVoucherId?: string;
    voucherType?: string; voucherId?: string; partyId?: string },
): Promise<PaymentLedgerEntry[]> {
  const r = await client.query<Row>(
    `SELECT ${COLS} FROM payment_ledger_entry
     WHERE tenant_id=$1
       AND ($2::text IS NULL OR against_voucher_type=$2)
       AND ($3::text IS NULL OR against_voucher_id=$3)
       AND ($4::text IS NULL OR voucher_type=$4)
       AND ($5::text IS NULL OR voucher_id=$5)
       AND ($6::text IS NULL OR party_id=$6)
     ORDER BY posting_date, created_at, id`,
    [tenantId, filter.againstVoucherType ?? null, filter.againstVoucherId ?? null,
     filter.voucherType ?? null, filter.voucherId ?? null, filter.partyId ?? null]);
  return r.rows.map(toRecord);
}

/** Outstanding = Σ amount theo against_voucher (§4.8), chuỗi decimal (P3). */
export async function outstandingFor(
  client: PoolClient, tenantId: string, againstVoucherType: string, againstVoucherId: string,
): Promise<string> {
  const r = await client.query<{ total: string }>(
    `SELECT COALESCE(SUM(amount),0)::text AS total FROM payment_ledger_entry
     WHERE tenant_id=$1 AND against_voucher_type=$2 AND against_voucher_id=$3`,
    [tenantId, againstVoucherType, againstVoucherId]);
  return new Decimal(r.rows[0]?.total ?? "0").toString();
}

/**
 * Đảo mọi entry của một voucher theo từng against_voucher (gộp ròng):
 * hủy chứng từ = ghi entry đảo, không sửa/xóa ledger (P2).
 * Trả danh sách against_voucher bị ảnh hưởng để refresh projection.
 */
export async function reversePaymentLedgerForVoucher(
  client: PoolClient, tenantId: string, voucherType: string, voucherId: string,
  postingDate: string,
): Promise<{ againstVoucherType: string; againstVoucherId: string }[]> {
  const groups = await client.query<{
    company_id: string; party_type: string; party_id: string;
    against_voucher_type: string; against_voucher_id: string;
    currency: string; due_date: string | null; account_id: string | null;
    total: string; total_company: string; first_id: string;
  }>(
    `SELECT company_id, party_type, party_id, against_voucher_type, against_voucher_id,
       currency, due_date::text, account_id,
       SUM(amount)::text AS total, SUM(amount_in_company_currency)::text AS total_company,
       (ARRAY_AGG(id ORDER BY created_at, id))[1] AS first_id
     FROM payment_ledger_entry
     WHERE tenant_id=$1 AND voucher_type=$2 AND voucher_id=$3
     GROUP BY company_id, party_type, party_id, against_voucher_type,
       against_voucher_id, currency, due_date, account_id`,
    [tenantId, voucherType, voucherId]);
  const affected: { againstVoucherType: string; againstVoucherId: string }[] = [];
  for (const g of groups.rows) {
    const total = new Decimal(g.total);
    if (total.isZero()) continue;
    await postPaymentLedger(client, tenantId, [{
      companyId: g.company_id, partyType: g.party_type, partyId: g.party_id,
      voucherType, voucherId,
      againstVoucherType: g.against_voucher_type, againstVoucherId: g.against_voucher_id,
      amount: total.negated().toString(),
      amountInCompanyCurrency: new Decimal(g.total_company).negated().toString(),
      currency: g.currency, postingDate,
      ...(g.due_date ? { dueDate: g.due_date } : {}),
      ...(g.account_id ? { accountId: g.account_id } : {}),
      reversesEntryId: g.first_id,
      remarks: `Đảo sổ cái thanh toán khi hủy ${voucherType} ${voucherId}`,
    }]);
    affected.push({
      againstVoucherType: g.against_voucher_type, againstVoucherId: g.against_voucher_id,
    });
  }
  return affected;
}

/**
 * Cập nhật bản chiếu outstanding_amount + status trên hóa đơn từ ledger.
 * Ledger là nguồn sự thật; field trên chứng từ chỉ để hiển thị/lọc (P2).
 */
export async function refreshInvoiceOutstanding(
  client: PoolClient, tenantId: string, doctype: string, name: string,
): Promise<string> {
  const outstanding = await outstandingFor(client, tenantId, doctype, name);
  const r = await client.query<{ id: string; docstatus: number; data: Record<string, unknown> }>(
    "SELECT id, docstatus, data FROM document WHERE tenant_id=$1 AND doctype=$2 AND name=$3 FOR UPDATE",
    [tenantId, doctype, name]);
  const doc = r.rows[0];
  if (!doc) return outstanding;
  const grand = new Decimal(String(doc.data["grand_total"] ?? "0"));
  const out = new Decimal(outstanding);
  doc.data["outstanding_amount"] = outstanding;
  doc.data["status"] = doc.docstatus === 2 ? "Đã hủy"
    : out.isZero() ? "Đã thanh toán"
    : grand.gt(0) && out.lt(grand) ? "Thanh toán một phần"
    : "Chưa thanh toán";
  await client.query("UPDATE document SET data=$3 WHERE tenant_id=$1 AND id=$2",
    [tenantId, doc.id, JSON.stringify(doc.data)]);
  return outstanding;
}

/** Hóa đơn submit: ghi ledger (+grand; return ghi vào gốc) + refresh chiếu. */
export async function postInvoiceLedger(
  client: PoolClient, tenantId: string,
  input: { companyId: string; kind: string; name: string; partyId: string;
    grandTotal: string; grandTotalInCompanyCurrency?: string;
    currency: string; dueDate: string; postingDate: string;
    isReturn: boolean; returnAgainst?: string },
): Promise<void> {
  const against = input.isReturn ? input.returnAgainst ?? input.name : input.name;
  await postPaymentLedger(client, tenantId, [{
    companyId: input.companyId,
    partyType: input.kind === "Sales Invoice" ? "Customer" : "Supplier",
    partyId: input.partyId, voucherType: input.kind, voucherId: input.name,
    againstVoucherType: input.kind, againstVoucherId: against,
    amount: input.grandTotal,
    ...(input.grandTotalInCompanyCurrency !== undefined
      ? { amountInCompanyCurrency: input.grandTotalInCompanyCurrency } : {}),
    currency: input.currency,
    dueDate: input.dueDate, postingDate: input.postingDate,
  }]);
  await refreshInvoiceOutstanding(client, tenantId, input.kind, against);
  if (against !== input.name) {
    await refreshInvoiceOutstanding(client, tenantId, input.kind, input.name);
  }
}

/** Hóa đơn cancel: ghi đảo ledger + refresh mọi chiếu bị ảnh hưởng. */
export async function cancelInvoiceLedger(
  client: PoolClient, tenantId: string, kind: string, name: string, postingDate: string,
): Promise<void> {
  const affected = await reversePaymentLedgerForVoucher(client, tenantId, kind, name, postingDate);
  for (const a of affected) {
    await refreshInvoiceOutstanding(client, tenantId, a.againstVoucherType, a.againstVoucherId);
  }
  await refreshInvoiceOutstanding(client, tenantId, kind, name);
}

/** Chặn hủy hóa đơn khi còn phân bổ thanh toán ròng hoặc return đang hiệu lực. */
export async function assertInvoiceCancellable(
  client: PoolClient, tenantId: string, kind: string, name: string,
): Promise<void> {
  const alloc = await client.query<{ total: string; names: string | null }>(
    `SELECT COALESCE(SUM(amount),0)::text AS total,
       STRING_AGG(DISTINCT voucher_id, ', ') AS names
     FROM payment_ledger_entry
     WHERE tenant_id=$1 AND against_voucher_type=$2 AND against_voucher_id=$3
       AND voucher_type='Payment Entry'`,
    [tenantId, kind, name]);
  const returns = await client.query<{ name: string }>(
    `SELECT name FROM document WHERE tenant_id=$1 AND doctype=$2 AND docstatus=1
       AND data->>'is_return'='true' AND data->>'return_against'=$3`,
    [tenantId, kind, name]);
  const blockers = [
    ...(new Decimal(alloc.rows[0]?.total ?? "0").isZero() ? []
      : [`Payment Entry ${alloc.rows[0]?.names ?? ""}`]),
    ...returns.rows.map((r) => `${kind} ${r.name}`),
  ];
  if (blockers.length > 0) {
    throw new KernelError("LINKED_DOCUMENTS",
      `Không hủy được vì còn chứng từ đã ghi sổ tham chiếu: ${blockers.join(", ")}`);
  }
}
