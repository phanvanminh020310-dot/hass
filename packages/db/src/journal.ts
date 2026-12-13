import { Decimal, KernelError } from "@hass/core";
import type { PoolClient } from "pg";
import { findAccount } from "./accounts.js";
import { listChildren } from "./child.js";
import { assertDimensionsDefined, resolveCostCenter } from "./dimensions.js";
import { postGL, reverseGL, type GLEntryInput } from "./gl.js";
import { registerHooks, type DocumentRecord } from "./lifecycle.js";
import "./period.js";

async function resolveCompany(client: PoolClient, tenantId: string, ref: unknown): Promise<{ id: string; defaultCurrency: string | null }> {
  if (typeof ref !== "string" || !ref) {
    throw new KernelError("VALIDATION", "Thiếu công ty", { company: "Bắt buộc" });
  }
  const r = await client.query<{ id: string; default_currency: string | null }>(
    "SELECT id, default_currency FROM company WHERE tenant_id=$1 AND (name=$2 OR abbr=$2 OR id::text=$2) LIMIT 1",
    [tenantId, ref]);
  if (!r.rows[0]) throw new KernelError("VALIDATION", `Công ty không tồn tại: ${ref}`, { company: "Không tồn tại" });
  return { id: r.rows[0].id, defaultCurrency: r.rows[0].default_currency };
}

function decField(data: Record<string, unknown>, key: string): Decimal {
  const value = data[key];
  if (value === undefined || value === null || value === "") return new Decimal(0);
  try { return new Decimal(String(value)); } catch {
    throw new KernelError("VALIDATION", `Giá trị số không hợp lệ: ${key}`, { [key]: "Không phải số" });
  }
}

async function buildEntries(client: PoolClient, tenantId: string, doc: DocumentRecord,
  companyId: string): Promise<{ entries: GLEntryInput[]; totalDebit: Decimal; totalCredit: Decimal }> {
  const rows = await listChildren(client, tenantId, doc.id, "accounts");
  if (rows.length < 2) {
    throw new KernelError("VALIDATION", "Bút toán cần ít nhất 2 dòng", { accounts: "Tối thiểu 2 dòng" });
  }
  const multi = doc.data["multi_currency"] === true;
  const rate = multi ? decField(doc.data, "exchange_rate") : new Decimal(1);
  if (multi && rate.lte(0)) throw new KernelError("VALIDATION", "Thiếu tỷ giá đa tiền tệ", { exchange_rate: "Phải > 0" });
  const entries: GLEntryInput[] = [];
  let totalDebit = new Decimal(0); let totalCredit = new Decimal(0);
  for (const row of rows) {
    const accountRef = String(row.data["account"] ?? "");
    const account = await findAccount(client, tenantId, companyId, accountRef);
    let debit = decField(row.data, "debit"); let credit = decField(row.data, "credit");
    let debitAcc = decField(row.data, "debit_in_account_currency");
    let creditAcc = decField(row.data, "credit_in_account_currency");
    if (multi) {
      if (debitAcc.isZero() && creditAcc.isZero()) { debitAcc = debit; creditAcc = credit; }
      debit = debitAcc.times(rate).toDecimalPlaces(4);
      credit = creditAcc.times(rate).toDecimalPlaces(4);
    } else { debitAcc = debit; creditAcc = credit; }
    totalDebit = totalDebit.plus(debit); totalCredit = totalCredit.plus(credit);
    const dimensionsRaw = row.data["dimensions"];
    let dimensions: Record<string, string> = {};
    if (typeof dimensionsRaw === "string" && dimensionsRaw.trim()) {
      try { dimensions = JSON.parse(dimensionsRaw) as Record<string, string>; } catch {
        throw new KernelError("VALIDATION", "Chiều phân tích phải là JSON", { dimensions: "JSON không hợp lệ" });
      }
    } else if (dimensionsRaw && typeof dimensionsRaw === "object") {
      dimensions = dimensionsRaw as Record<string, string>;
    }
    await assertDimensionsDefined(client, tenantId, dimensions);
    let costCenterId: string | undefined;
    const ccRef = row.data["cost_center_id"] ?? row.data["cost_center"];
    if (typeof ccRef === "string" && ccRef) {
      costCenterId = (await resolveCostCenter(client, tenantId, companyId, ccRef)).id;
    }
    entries.push({
      accountId: account.id,
      ...(debit.gt(0) ? { debit: debit.toString() } : {}),
      ...(credit.gt(0) ? { credit: credit.toString() } : {}),
      debitInAccountCurrency: debitAcc.toString(), creditInAccountCurrency: creditAcc.toString(),
      ...(multi && typeof doc.data["currency"] === "string" ? { accountCurrency: doc.data["currency"] } : {}),
      ...(typeof row.data["party_type"] === "string" && row.data["party_type"] ? { partyType: row.data["party_type"] } : {}),
      ...(typeof row.data["party"] === "string" && row.data["party"] ? { partyId: row.data["party"] } : {}),
      voucherLineId: row.id,
      ...(typeof row.data["remarks"] === "string" && row.data["remarks"] ? { remarks: row.data["remarks"] } : {}),
      ...(Object.keys(dimensions).length ? { dimensions } : {}),
      ...(costCenterId ? { costCenterId } : {}),
    });
  }
  return { entries, totalDebit, totalCredit };
}

function voucherRef(doc: DocumentRecord, companyId: string) {
  return {
    companyId,
    postingDate: String(doc.data["posting_date"] ?? ""),
    voucherType: String(doc.data["voucher_type"] ?? "Journal Entry"),
    voucherId: doc.name,
    isOpening: doc.data["voucher_type"] === "Opening Entry",
    ...(typeof doc.data["finance_book"] === "string" && doc.data["finance_book"]
      ? { financeBook: doc.data["finance_book"] } : {}),
  };
}

/** Controller Journal Entry: submit ghi GL, cancel đảo, cùng transaction chứng từ (P4). */
export function registerJournalEntryHooks(): void {
  registerHooks("Journal Entry", {
    validate: async (doc, client) => {
      await resolveCompany(client, doc.tenantId, doc.data["company"]);
      if (!doc.data["posting_date"]) {
        throw new KernelError("VALIDATION", "Thiếu ngày ghi sổ", { posting_date: "Bắt buộc" });
      }
    },
    beforeSubmit: async (doc, client) => {
      const company = await resolveCompany(client, doc.tenantId, doc.data["company"]);
      const { totalDebit, totalCredit } = await buildEntries(client, doc.tenantId, doc, company.id);
      const diff = totalDebit.minus(totalCredit);
      if (diff.abs().gt("0.01")) {
        throw new KernelError("UNBALANCED",
          `Bút toán lệch ${diff.toString()} (tổng Nợ ${totalDebit.toString()}, tổng Có ${totalCredit.toString()})`);
      }
      doc.data["total_debit"] = totalDebit.toString();
      doc.data["total_credit"] = totalCredit.toString();
      await client.query("UPDATE document SET data=$3 WHERE tenant_id=$1 AND id=$2",
        [doc.tenantId, doc.id, JSON.stringify(doc.data)]);
    },
    onSubmit: async (doc, client) => {
      const company = await resolveCompany(client, doc.tenantId, doc.data["company"]);
      const { entries } = await buildEntries(client, doc.tenantId, doc, company.id);
      await postGL(client, doc.tenantId, voucherRef(doc, company.id), entries);
    },
    onCancel: async (doc, client) => {
      const company = await resolveCompany(client, doc.tenantId, doc.data["company"]);
      await reverseGL(client, doc.tenantId, voucherRef(doc, company.id),
        String(doc.data["posting_date"] ?? ""));
    },
  });
}
