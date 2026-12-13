import { Decimal, KernelError } from "@hass/core";
import type { PoolClient } from "pg";
import { getBankAccount } from "./bank.js";

/** Import sao kê ngân hàng CSV (M5-T07): dry-run báo lỗi từng dòng. */
/** Tách một dòng CSV tôn trọng dấu ngoặc kép. */
function splitCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = []; let current = ""; let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i] as string;
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { current += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else current += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { cells.push(current.trim()); current = ""; }
    else current += ch;
  }
  cells.push(current.trim());
  return cells;
}
function parseDate(raw: string): string | null {
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const vn = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  const [y, m, d] = iso
    ? [Number(iso[1]), Number(iso[2]), Number(iso[3])]
    : vn ? [Number(vn[3]), Number(vn[2]), Number(vn[1])] : [0, 0, 0];
  const date = new Date(Date.UTC(y, m - 1, d));
  if (!y || date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1
    || date.getUTCDate() !== d) return null;
  return date.toISOString().slice(0, 10);
}
function parseAmount(raw: string): Decimal | null {
  let value = raw.replace(/\s/g, "").replace(/[₫$]/g, "");
  if (!value) return null;
  const hasDot = value.includes("."); const hasComma = value.includes(",");
  if (hasDot && hasComma) {
    value = value.lastIndexOf(",") > value.lastIndexOf(".")
      ? value.replaceAll(".", "").replace(",", ".")
      : value.replaceAll(",", "");
  } else if (hasComma) {
    // 1.000,50 kiểu VN (dấu phẩy thập phân) hoặc 1,000 kiểu EN (ngăn nghìn)
    value = /^-?\d{1,3}(,\d{3})+$/.test(value)
      ? value.replaceAll(",", "") : value.replace(",", ".");
  } else if (/^-?\d{1,3}(\.\d{3})+$/.test(value)) {
    value = value.replaceAll(".", "");
  }
  try {
    const amount = new Decimal(value);
    return amount.isFinite() ? amount : null;
  } catch { return null; }
}

export interface StatementImportResult {
  dryRun: boolean; totalRows: number; validRows: number;
  imported: number; duplicates: number;
  errors: { line: number; message: string }[];
}
/**
 * Import sao kê CSV: cột date/ngày, amount/số tiền (hoặc deposit/withdrawal,
 * ghi có/ghi nợ), reference/tham chiếu, description/diễn giải.
 * Dry-run chỉ kiểm tra + báo lỗi từng dòng, không ghi (P4 khi import thật).
 */
export async function importBankStatement(
  client: PoolClient, tenantId: string,
  input: { bankAccountId: string; csv: string; dryRun: boolean },
): Promise<StatementImportResult> {
  const account = await getBankAccount(client, tenantId, input.bankAccountId);
  const lines = input.csv.replace(/^\uFEFF/, "").split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  if (lines.length < 2) {
    throw new KernelError("VALIDATION", "Sao kê CSV cần dòng tiêu đề và ít nhất 1 dòng dữ liệu",
      { csv: "Thiếu dữ liệu" });
  }
  const delimiter = (lines[0] as string).includes(";") ? ";" : ",";
  const header = splitCsvLine(lines[0] as string, delimiter)
    .map((h) => h.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""));
  const col = (...names: string[]) => header.findIndex((h) => names.includes(h));
  const dateCol = col("date", "posting_date", "ngay", "ngay_giao_dich");
  const amountCol = col("amount", "so_tien", "gia_tri");
  const creditCol = col("deposit", "credit", "ghi_co", "tien_vao");
  const debitCol = col("withdrawal", "debit", "ghi_no", "tien_ra");
  const refCol = col("reference", "reference_no", "tham_chieu", "so_tham_chieu");
  const descCol = col("description", "dien_giai", "noi_dung", "remarks");
  if (dateCol < 0 || (amountCol < 0 && creditCol < 0 && debitCol < 0)) {
    throw new KernelError("VALIDATION",
      "Sao kê thiếu cột ngày hoặc cột số tiền (amount/deposit/withdrawal)", { csv: "Thiếu cột" });
  }
  const errors: { line: number; message: string }[] = [];
  const valid: { postingDate: string; amount: Decimal;
    referenceNo: string | null; description: string | null }[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cells = splitCsvLine(lines[i] as string, delimiter);
    const postingDate = parseDate(cells[dateCol] ?? "");
    if (!postingDate) {
      errors.push({ line: i + 1, message: `Ngày không hợp lệ: ${cells[dateCol] ?? ""}` });
      continue;
    }
    let amount: Decimal | null = null;
    if (amountCol >= 0) amount = parseAmount(cells[amountCol] ?? "");
    else {
      const credit = creditCol >= 0 ? parseAmount(cells[creditCol] ?? "") : null;
      const debit = debitCol >= 0 ? parseAmount(cells[debitCol] ?? "") : null;
      if (credit && !credit.isZero()) amount = credit.abs();
      else if (debit && !debit.isZero()) amount = debit.abs().negated();
    }
    if (!amount || amount.isZero()) {
      errors.push({ line: i + 1, message: `Số tiền không hợp lệ: ${cells[amountCol] ?? ""}` });
      continue;
    }
    valid.push({ postingDate, amount,
      referenceNo: refCol >= 0 && cells[refCol] ? cells[refCol] as string : null,
      description: descCol >= 0 && cells[descCol] ? cells[descCol] as string : null });
  }
  let imported = 0; let duplicates = 0;
  const seen = new Set<string>();
  for (const row of valid) {
    const key = `${row.postingDate}|${row.amount.toString()}|${row.referenceNo ?? ""}`;
    if (row.referenceNo && seen.has(key)) { duplicates += 1; continue; }
    seen.add(key);
    const exists = row.referenceNo ? await client.query(
      `SELECT 1 FROM bank_transaction WHERE tenant_id=$1 AND bank_account_id=$2
         AND posting_date=$3 AND amount=$4 AND reference_no=$5`,
      [tenantId, account.id, row.postingDate, row.amount.toString(), row.referenceNo]) : null;
    if (exists && exists.rows.length > 0) { duplicates += 1; continue; }
    if (!input.dryRun) {
      await client.query(
        `INSERT INTO bank_transaction (tenant_id, company_id, bank_account_id,
           posting_date, amount, currency, reference_no, description)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [tenantId, account.companyId, account.id, row.postingDate,
         row.amount.toString(), account.currency, row.referenceNo, row.description]);
      imported += 1;
    }
  }
  return { dryRun: input.dryRun, totalRows: lines.length - 1,
    validRows: valid.length, imported, duplicates, errors };
}

