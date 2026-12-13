import { Decimal, KernelError } from "@hass/core";
import type { PoolClient } from "pg";
import { decField, paymentTypeOf, resolvePaymentCompany, str } from "./payment-queries.js";
import type { DocumentRecord } from "./lifecycle.js";

/** Ngân hàng + sao kê (M5-T07): import CSV dry-run, gợi ý khớp, đối soát. */
export interface BankAccountRecord {
  id: string; companyId: string; bankName: string; accountName: string;
  accountNumber: string; iban: string | null; currency: string;
  glAccountId: string | null; isCompanyAccount: boolean; disabled: boolean;
}
export interface BankTransactionRecord {
  id: string; companyId: string; bankAccountId: string; postingDate: string;
  amount: string; currency: string; referenceNo: string | null;
  description: string | null; partyType: string | null; partyId: string | null;
  status: string; paymentEntryName: string | null;
}
interface AccountRow { id: string; company_id: string; bank_name: string;
  account_name: string; account_number: string; iban: string | null; currency: string;
  gl_account_id: string | null; is_company_account: boolean; disabled: boolean }
interface TxnRow { id: string; company_id: string; bank_account_id: string;
  posting_date: string; amount: string; currency: string; reference_no: string | null;
  description: string | null; party_type: string | null; party_id: string | null;
  status: string; payment_entry_name: string | null }
const ACCOUNT_COLS = `id, company_id, bank_name, account_name, account_number, iban,
  currency, gl_account_id, is_company_account, disabled`;
const TXN_COLS = `id, company_id, bank_account_id, posting_date::text, amount::text,
  currency, reference_no, description, party_type, party_id, status, payment_entry_name`;
const toAccount = (r: AccountRow): BankAccountRecord => ({
  id: r.id, companyId: r.company_id, bankName: r.bank_name, accountName: r.account_name,
  accountNumber: r.account_number, iban: r.iban, currency: r.currency,
  glAccountId: r.gl_account_id, isCompanyAccount: r.is_company_account, disabled: r.disabled,
});
const toTxn = (r: TxnRow): BankTransactionRecord => ({
  id: r.id, companyId: r.company_id, bankAccountId: r.bank_account_id,
  postingDate: r.posting_date, amount: r.amount, currency: r.currency,
  referenceNo: r.reference_no, description: r.description, partyType: r.party_type,
  partyId: r.party_id, status: r.status, paymentEntryName: r.payment_entry_name,
});

export async function createBankAccount(
  client: PoolClient, tenantId: string,
  input: { companyId: string; bankName: string; accountName: string;
    accountNumber: string; iban?: string; currency?: string; glAccountId?: string },
): Promise<BankAccountRecord> {
  const company = await resolvePaymentCompany(client, tenantId, input.companyId);
  const r = await client.query<AccountRow>(
    `INSERT INTO bank_account (tenant_id, company_id, bank_name, account_name,
       account_number, iban, currency, gl_account_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (tenant_id, company_id, account_number) DO UPDATE
       SET bank_name=EXCLUDED.bank_name, account_name=EXCLUDED.account_name,
         iban=EXCLUDED.iban, currency=EXCLUDED.currency,
         gl_account_id=EXCLUDED.gl_account_id
     RETURNING ${ACCOUNT_COLS}`,
    [tenantId, company.id, input.bankName, input.accountName, input.accountNumber,
     input.iban ?? null, input.currency ?? "VND", input.glAccountId ?? null]);
  return toAccount(r.rows[0] as AccountRow);
}
export async function listBankAccounts(
  client: PoolClient, tenantId: string, companyId: string,
): Promise<BankAccountRecord[]> {
  const company = await resolvePaymentCompany(client, tenantId, companyId);
  const r = await client.query<AccountRow>(
    `SELECT ${ACCOUNT_COLS} FROM bank_account
     WHERE tenant_id=$1 AND company_id=$2 ORDER BY bank_name, account_number`,
    [tenantId, company.id]);
  return r.rows.map(toAccount);
}
export async function getBankAccount(
  client: PoolClient, tenantId: string, id: string,
): Promise<BankAccountRecord> {
  const r = await client.query<AccountRow>(
    `SELECT ${ACCOUNT_COLS} FROM bank_account WHERE tenant_id=$1 AND id=$2`, [tenantId, id]);
  if (!r.rows[0]) throw new KernelError("NOT_FOUND", "Không tìm thấy tài khoản ngân hàng");
  return toAccount(r.rows[0]);
}
export async function listBankTransactions(
  client: PoolClient, tenantId: string,
  filter: { bankAccountId: string; status?: string },
): Promise<BankTransactionRecord[]> {
  const r = await client.query<TxnRow>(
    `SELECT ${TXN_COLS} FROM bank_transaction
     WHERE tenant_id=$1 AND bank_account_id=$2 AND ($3::text IS NULL OR status=$3)
     ORDER BY posting_date, created_at, id`,
    [tenantId, filter.bankAccountId, filter.status ?? null]);
  return r.rows.map(toTxn);
}

export interface BankMatchSuggestion {
  paymentEntryId: string; paymentEntryName: string; paymentType: string;
  partyId: string; postingDate: string; signedAmount: string;
  referenceNo: string | null; score: number; reasons: string[];
}
/** Số tiền có dấu của Payment Entry nhìn từ tài khoản ngân hàng này. */
function signedAmountFor(
  doc: DocumentRecord, account: BankAccountRecord, glNumber: string | null,
): Decimal | null {
  const type = paymentTypeOf(doc);
  const paid = decField(doc.data, "paid_amount");
  const receivedRaw = decField(doc.data, "received_amount");
  const received = receivedRaw.gt(0) ? receivedRaw : paid;
  const from = str(doc.data["paid_from"]); const to = str(doc.data["paid_to"]);
  const bankRef = str(doc.data["bank_account"]);
  const isThisBank = bankRef === account.accountNumber || bankRef === account.accountName
    || (glNumber !== null && (from === glNumber || to === glNumber));
  if (type === "Receive") return isThisBank || !bankRef ? paid : null;
  if (type === "Pay") return isThisBank || !bankRef ? paid.negated() : null;
  if (glNumber && to === glNumber) return received;
  if (glNumber && from === glNumber) return paid.negated();
  return null;
}
/** Gợi ý khớp theo số tiền + ngày + tham chiếu, kèm điểm và lý do. */
export async function suggestBankMatches(
  client: PoolClient, tenantId: string, bankTransactionId: string,
): Promise<BankMatchSuggestion[]> {
  const txnR = await client.query<TxnRow>(
    `SELECT ${TXN_COLS} FROM bank_transaction WHERE tenant_id=$1 AND id=$2`,
    [tenantId, bankTransactionId]);
  if (!txnR.rows[0]) throw new KernelError("NOT_FOUND", "Không tìm thấy giao dịch ngân hàng");
  const txn = toTxn(txnR.rows[0]);
  if (txn.status === "Reconciled") return [];
  const account = await getBankAccount(client, tenantId, txn.bankAccountId);
  let glNumber: string | null = null;
  if (account.glAccountId) {
    const r = await client.query<{ account_number: string }>(
      "SELECT account_number FROM account WHERE tenant_id=$1 AND id=$2",
      [tenantId, account.glAccountId]);
    glNumber = r.rows[0]?.account_number ?? null;
  }
  const company = await resolvePaymentCompany(client, tenantId, account.companyId);
  const docs = await client.query<{
    id: string; name: string; docstatus: number; data: Record<string, unknown>;
  }>(
    `SELECT id, name, docstatus, data FROM document
     WHERE tenant_id=$1 AND doctype='Payment Entry' AND docstatus=1
       AND data->>'company'=$2
       AND name NOT IN (SELECT payment_entry_name FROM bank_transaction
         WHERE tenant_id=$1 AND status='Reconciled' AND payment_entry_name IS NOT NULL)`,
    [tenantId, company.name]);
  const txnAmount = new Decimal(txn.amount);
  const suggestions: BankMatchSuggestion[] = [];
  for (const row of docs.rows) {
    const doc: DocumentRecord = { id: row.id, tenantId, doctype: "Payment Entry",
      name: row.name, docstatus: 1, version: 1, ownerId: "", amendedFrom: null,
      data: row.data, custom: {} };
    const signed = signedAmountFor(doc, account, glNumber);
    if (!signed || !signed.equals(txnAmount)) continue;
    const reasons = ["Khớp số tiền"];
    let score = 50;
    const ref = str(row.data["reference_no"]) ?? null;
    if (ref && txn.referenceNo && ref === txn.referenceNo) {
      score += 30; reasons.push("Khớp số tham chiếu");
    }
    const postingDate = String(row.data["posting_date"] ?? "");
    const dayDiff = Math.abs(Math.round(
      (Date.parse(`${postingDate}T00:00:00Z`) - Date.parse(`${txn.postingDate}T00:00:00Z`))
      / 86_400_000));
    if (dayDiff === 0) { score += 20; reasons.push("Cùng ngày"); }
    else if (dayDiff <= 3) { score += 10; reasons.push(`Lệch ${dayDiff} ngày`); }
    else if (dayDiff <= 7) { score += 5; reasons.push(`Lệch ${dayDiff} ngày`); }
    suggestions.push({
      paymentEntryId: row.id, paymentEntryName: row.name,
      paymentType: paymentTypeOf(doc), partyId: str(row.data["party"]) ?? "",
      postingDate, signedAmount: signed.toString(), referenceNo: ref, score, reasons,
    });
  }
  return suggestions.sort((a, b) => b.score - a.score
    || a.paymentEntryName.localeCompare(b.paymentEntryName));
}

export async function reconcileBankTransaction(
  client: PoolClient, tenantId: string,
  input: { bankTransactionId: string; paymentEntryName: string },
): Promise<BankTransactionRecord> {
  const suggestions = await suggestBankMatches(client, tenantId, input.bankTransactionId);
  if (!suggestions.some((s) => s.paymentEntryName === input.paymentEntryName)) {
    throw new KernelError("VALIDATION",
      `Phiếu ${input.paymentEntryName} không khớp số tiền/giao dịch ngân hàng này`,
      { paymentEntryName: input.paymentEntryName });
  }
  const r = await client.query<TxnRow>(
    `UPDATE bank_transaction SET status='Reconciled', payment_entry_name=$3
     WHERE tenant_id=$1 AND id=$2 RETURNING ${TXN_COLS}`,
    [tenantId, input.bankTransactionId, input.paymentEntryName]);
  const txn = toTxn(r.rows[0] as TxnRow);
  const account = await getBankAccount(client, tenantId, txn.bankAccountId);
  const doc = await client.query<{ id: string; data: Record<string, unknown> }>(
    `SELECT id, data FROM document WHERE tenant_id=$1 AND doctype='Payment Entry' AND name=$2`,
    [tenantId, input.paymentEntryName]);
  if (doc.rows[0]) {
    const data: Record<string, unknown> = { ...doc.rows[0].data, bank_account: account.accountNumber };
    if (!data["reference_no"] && txn.referenceNo) data["reference_no"] = txn.referenceNo;
    await client.query("UPDATE document SET data=$3 WHERE tenant_id=$1 AND id=$2",
      [tenantId, doc.rows[0].id, JSON.stringify(data)]);
  }
  return txn;
}
export async function unreconcileBankTransaction(
  client: PoolClient, tenantId: string, bankTransactionId: string,
): Promise<BankTransactionRecord> {
  const r = await client.query<TxnRow>(
    `UPDATE bank_transaction SET status='Unreconciled', payment_entry_name=NULL
     WHERE tenant_id=$1 AND id=$2 RETURNING ${TXN_COLS}`,
    [tenantId, bankTransactionId]);
  if (!r.rows[0]) throw new KernelError("NOT_FOUND", "Không tìm thấy giao dịch ngân hàng");
  return toTxn(r.rows[0]);
}
