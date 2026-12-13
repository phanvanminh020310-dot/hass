import { Decimal, KernelError } from "@hass/core";
import type { PoolClient } from "pg";
import { getAccount } from "./accounts.js";

export interface GLEntryInput {
  accountId: string; debit?: string; credit?: string;
  debitInAccountCurrency?: string; creditInAccountCurrency?: string;
  accountCurrency?: string; partyType?: string; partyId?: string;
  costCenterId?: string; voucherLineId?: string; against?: string; remarks?: string;
  dimensions?: Record<string, string>;
}
export interface VoucherRef {
  companyId: string; postingDate: string; voucherType: string; voucherId: string;
  isOpening?: boolean; financeBook?: string;
}
export interface GLEntryRecord {
  id: string; companyId: string; postingDate: string; accountId: string;
  debit: string; credit: string; voucherType: string; voucherId: string;
  cancelled: boolean; reversesEntryId: string | null; isOpening: boolean;
  partyType: string | null; partyId: string | null; costCenterId: string | null;
  dimensions: Record<string, string>; remarks: string | null; against: string | null;
  debitInAccountCurrency: string; creditInAccountCurrency: string;
  accountCurrency: string | null; financeBook: string | null;
}
interface Row { id: string; company_id: string; posting_date: string; account_id: string;
  debit: string; credit: string; voucher_type: string; voucher_id: string;
  cancelled: boolean; reverses_entry_id: string | null; is_opening: boolean;
  party_type: string | null; party_id: string | null; cost_center_id: string | null;
  dimensions: Record<string, string>; remarks: string | null; against: string | null;
  debit_in_account_currency: string; credit_in_account_currency: string;
  account_currency: string | null; finance_book: string | null }
const COLS = `id, company_id, posting_date::text, account_id, debit::text, credit::text,
  voucher_type, voucher_id, cancelled, reverses_entry_id, is_opening, party_type, party_id,
  cost_center_id, dimensions, remarks, against,
  debit_in_account_currency::text, credit_in_account_currency::text, account_currency, finance_book`;
function toRecord(r: Row): GLEntryRecord {
  return { id: r.id, companyId: r.company_id, postingDate: r.posting_date, accountId: r.account_id,
    debit: r.debit, credit: r.credit, voucherType: r.voucher_type, voucherId: r.voucher_id,
    cancelled: r.cancelled, reversesEntryId: r.reverses_entry_id, isOpening: r.is_opening,
    partyType: r.party_type, partyId: r.party_id, costCenterId: r.cost_center_id,
    dimensions: r.dimensions ?? {}, remarks: r.remarks, against: r.against,
    debitInAccountCurrency: r.debit_in_account_currency,
    creditInAccountCurrency: r.credit_in_account_currency,
    accountCurrency: r.account_currency, financeBook: r.finance_book };
}

/** Điểm mở rộng M3-T05: kiểm tra kỳ khóa + cập nhật projection trong cùng transaction. */
export interface GLPostHooks {
  beforePost?: (client: PoolClient, tenantId: string, voucher: VoucherRef) => Promise<void>;
  afterPost?: (client: PoolClient, tenantId: string, voucher: VoucherRef, entries: GLEntryRecord[]) => Promise<void>;
}
let postHooks: GLPostHooks = {};
export function registerGLPostHooks(hooks: GLPostHooks): void { postHooks = hooks; }

/**
 * Ghi sổ cái cho một chứng từ (§4.5): Decimal, chặn tài khoản tổng hợp,
 * chênh lệch ≤0.01 vào Round Off của company, lớn hơn UNBALANCED.
 * Chạy trong transaction của caller (P4).
 */
export async function postGL(client: PoolClient, tenantId: string, voucher: VoucherRef,
  inputs: GLEntryInput[]): Promise<GLEntryRecord[]> {
  if (inputs.length === 0) throw new KernelError("VALIDATION", "Chứng từ không có dòng bút toán");
  await postHooks.beforePost?.(client, tenantId, voucher);
  const lines = inputs.map((input) => ({
    ...input,
    debitDec: new Decimal(input.debit ?? "0"),
    creditDec: new Decimal(input.credit ?? "0"),
  }));
  for (const line of lines) {
    const account = await getAccount(client, tenantId, line.accountId);
    if (account.companyId !== voucher.companyId) {
      throw new KernelError("VALIDATION", `Tài khoản ${account.accountNumber} thuộc công ty khác`, { account: "Khác công ty" });
    }
    if (account.isGroup) {
      throw new KernelError("VALIDATION", `Không ghi sổ vào tài khoản tổng hợp ${account.accountNumber}`, { account: "Tài khoản tổng hợp" });
    }
    if (account.disabled) throw new KernelError("VALIDATION", `Tài khoản ${account.accountNumber} đã khóa`);
    if (line.debitDec.lt(0) || line.creditDec.lt(0) || line.debitDec.gt(0) === line.creditDec.gt(0)) {
      throw new KernelError("VALIDATION", "Mỗi dòng bút toán phải có đúng một phía Nợ hoặc Có lớn hơn 0");
    }
  }
  const totalDebit = lines.reduce((s, l) => s.plus(l.debitDec), new Decimal(0));
  const totalCredit = lines.reduce((s, l) => s.plus(l.creditDec), new Decimal(0));
  const diff = totalDebit.minus(totalCredit);
  if (diff.abs().gt("0.01")) {
    throw new KernelError("UNBALANCED",
      `Bút toán lệch ${diff.toString()} (tổng Nợ ${totalDebit.toString()}, tổng Có ${totalCredit.toString()})`);
  }
  if (!diff.isZero()) {
    const comp = await client.query<{ round_off_account_id: string | null }>(
      "SELECT round_off_account_id FROM company WHERE tenant_id=$1 AND id=$2", [tenantId, voucher.companyId]);
    const roundOffId = comp.rows[0]?.round_off_account_id;
    if (!roundOffId) throw new KernelError("UNBALANCED", "Chưa cấu hình tài khoản Round Off cho công ty");
    lines.push({
      accountId: roundOffId, remarks: "Chênh lệch làm tròn",
      debitDec: diff.lt(0) ? diff.abs() : new Decimal(0),
      creditDec: diff.gt(0) ? diff : new Decimal(0),
    });
  }
  const inserted: GLEntryRecord[] = [];
  for (const line of lines) {
    const r = await client.query<Row>(
      `INSERT INTO gl_entry (tenant_id, company_id, posting_date, account_id, party_type, party_id,
         cost_center_id, debit, credit, debit_in_account_currency, credit_in_account_currency,
         account_currency, voucher_type, voucher_id, voucher_line_id, against, remarks,
         is_opening, finance_book, dimensions)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
       RETURNING id, company_id, posting_date::text, account_id, debit::text, credit::text,
         voucher_type, voucher_id, is_cancelled AS cancelled, reverses_entry_id, is_opening,
         party_type, party_id, cost_center_id, dimensions, remarks, against`,
      [tenantId, voucher.companyId, voucher.postingDate, line.accountId,
       line.partyType ?? null, line.partyId ?? null, line.costCenterId ?? null,
       line.debitDec.toString(), line.creditDec.toString(),
       line.debitInAccountCurrency ?? line.debitDec.toString(),
       line.creditInAccountCurrency ?? line.creditDec.toString(),
       line.accountCurrency ?? null, voucher.voucherType, voucher.voucherId,
       line.voucherLineId ?? null, line.against ?? null, line.remarks ?? null,
       voucher.isOpening ?? false, voucher.financeBook ?? null,
       JSON.stringify(line.dimensions ?? {})]);
    inserted.push(toRecord(r.rows[0] as Row));
  }
  await postHooks.afterPost?.(client, tenantId, voucher, inserted);
  return inserted;
}

/** Hủy chứng từ: ghi entry đảo cho mọi entry gốc chưa đảo + đánh dấu cancelled (P2). */
export async function reverseGL(client: PoolClient, tenantId: string, voucher: VoucherRef,
  reversalDate: string): Promise<GLEntryRecord[]> {
  await postHooks.beforePost?.(client, tenantId, { ...voucher, postingDate: reversalDate });
  const originals = await client.query<Row & { debit_in_account_currency: string; credit_in_account_currency: string; account_currency: string | null; voucher_line_id: string | null; finance_book: string | null }>(
    `SELECT ${COLS}, debit_in_account_currency::text, credit_in_account_currency::text,
       account_currency, voucher_line_id, finance_book
     FROM gl_entry_view
     WHERE tenant_id=$1 AND voucher_type=$2 AND voucher_id=$3 AND reverses_entry_id IS NULL AND NOT cancelled
     ORDER BY created_at, id`,
    [tenantId, voucher.voucherType, voucher.voucherId]);
  const reversed: GLEntryRecord[] = [];
  for (const orig of originals.rows) {
    const r = await client.query<Row>(
      `INSERT INTO gl_entry (tenant_id, company_id, posting_date, account_id, party_type, party_id,
         cost_center_id, debit, credit, debit_in_account_currency, credit_in_account_currency,
         account_currency, voucher_type, voucher_id, voucher_line_id, against, remarks,
         is_opening, finance_book, dimensions, reverses_entry_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
       RETURNING id, company_id, posting_date::text, account_id, debit::text, credit::text,
         voucher_type, voucher_id, true AS cancelled, reverses_entry_id, is_opening,
         party_type, party_id, cost_center_id, dimensions, remarks, against`,
      [tenantId, orig.company_id, reversalDate, orig.account_id, orig.party_type, orig.party_id,
       orig.cost_center_id, orig.credit, orig.debit,
       orig.credit_in_account_currency, orig.debit_in_account_currency, orig.account_currency,
       orig.voucher_type, orig.voucher_id, orig.voucher_line_id, orig.against,
       `Đảo bút toán hủy chứng từ ${orig.voucher_id}`, orig.is_opening, orig.finance_book,
       JSON.stringify(orig.dimensions ?? {}), orig.id]);
    const entry = toRecord(r.rows[0] as Row);
    reversed.push(entry);
    for (const entryId of [orig.id, entry.id]) {
      await client.query(
        `INSERT INTO gl_entry_status (tenant_id, entry_id, posting_date, is_cancelled, reason)
         VALUES ($1,$2,$3,true,'Hủy chứng từ') ON CONFLICT (entry_id) DO NOTHING`,
        [tenantId, entryId, entryId === orig.id ? orig.posting_date : reversalDate]);
    }
  }
  await postHooks.afterPost?.(client, tenantId, { ...voucher, postingDate: reversalDate }, reversed);
  return reversed;
}

export async function listGLEntries(client: PoolClient, tenantId: string, filter: {
  voucherType?: string; voucherId?: string; companyId?: string; accountId?: string;
}): Promise<GLEntryRecord[]> {
  const r = await client.query<Row>(
    `SELECT ${COLS} FROM gl_entry_view
     WHERE tenant_id=$1 AND ($2::text IS NULL OR voucher_type=$2)
       AND ($3::text IS NULL OR voucher_id=$3) AND ($4::uuid IS NULL OR company_id=$4)
       AND ($5::uuid IS NULL OR account_id=$5)
     ORDER BY posting_date, created_at, id`,
    [tenantId, filter.voucherType ?? null, filter.voucherId ?? null,
     filter.companyId ?? null, filter.accountId ?? null]);
  return r.rows.map(toRecord);
}
