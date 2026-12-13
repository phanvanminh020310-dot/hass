import { Decimal, KernelError } from "@hass/core";
import type { PoolClient } from "pg";
import { resolvePaymentCompany, str } from "./payment-queries.js";

/**
 * Tuổi nợ AR/AP (M5-T06) từ payment ledger tại ngày as-of:
 * outstanding = Σ amount (posting_date ≤ as-of) theo against_voucher,
 * bucket theo số ngày quá hạn từ due_date: 0-30 / 31-60 / 61-90 / 90+.
 * Hóa đơn chưa đến hạn nằm ở bucket 0-30 với ageDays âm.
 */
export type AgingBucket = "0-30" | "31-60" | "61-90" | "90+";
export const AGING_BUCKETS: AgingBucket[] = ["0-30", "31-60", "61-90", "90+"];

export interface AgingRow {
  partyType: string; partyId: string;
  voucherType: string; voucherId: string;
  postingDate: string; dueDate: string; currency: string;
  outstanding: string; outstandingInCompanyCurrency: string;
  ageDays: number; bucket: AgingBucket;
}
export interface AgingSummary {
  partyType: string; partyId: string; currency: string;
  buckets: Record<AgingBucket, string>; total: string;
  totalInCompanyCurrency: string;
}
export interface AgingReport {
  asOfDate: string; rows: AgingRow[]; summary: AgingSummary[];
  totals: { buckets: Record<AgingBucket, string>; total: string;
    totalInCompanyCurrency: string };
}

export function agingBucket(ageDays: number): AgingBucket {
  if (ageDays <= 30) return "0-30";
  if (ageDays <= 60) return "31-60";
  if (ageDays <= 90) return "61-90";
  return "90+";
}
function daysBetween(from: string, to: string): number {
  const ms = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  return Math.round(ms / 86_400_000);
}
const emptyBuckets = (): Record<AgingBucket, Decimal> => ({
  "0-30": new Decimal(0), "31-60": new Decimal(0),
  "61-90": new Decimal(0), "90+": new Decimal(0),
});
const bucketStrings = (b: Record<AgingBucket, Decimal>): Record<AgingBucket, string> => ({
  "0-30": b["0-30"].toString(), "31-60": b["31-60"].toString(),
  "61-90": b["61-90"].toString(), "90+": b["90+"].toString(),
});

export async function arApAging(
  client: PoolClient, tenantId: string,
  input: { companyId: string; asOfDate: string; partyType?: string },
): Promise<AgingReport> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.asOfDate)) {
    throw new KernelError("VALIDATION", "Ngày báo cáo phải dạng YYYY-MM-DD",
      { asOfDate: input.asOfDate });
  }
  const company = await resolvePaymentCompany(client, tenantId, input.companyId);
  const r = await client.query<{
    doctype: string; name: string; data: Record<string, unknown>;
    party_type: string; party_id: string; currency: string;
    outstanding: string; outstanding_company: string;
  }>(
    `SELECT d.doctype, d.name, d.data,
       MIN(p.party_type) AS party_type, MIN(p.party_id) AS party_id,
       MIN(p.currency) AS currency,
       SUM(p.amount)::text AS outstanding,
       SUM(p.amount_in_company_currency)::text AS outstanding_company
     FROM payment_ledger_entry p
     JOIN document d ON d.tenant_id = p.tenant_id
       AND d.doctype = p.against_voucher_type AND d.name = p.against_voucher_id
     WHERE p.tenant_id = $1 AND p.company_id = $2 AND p.posting_date <= $3
       AND d.doctype IN ('Sales Invoice','Purchase Invoice')
       AND ($4::text IS NULL OR p.party_type = $4)
     GROUP BY d.id, d.doctype, d.name, d.data
     HAVING SUM(p.amount) > 0
     ORDER BY MIN(p.party_type), MIN(p.party_id),
       COALESCE(NULLIF(d.data->>'due_date',''), d.data->>'posting_date'), d.name`,
    [tenantId, company.id, input.asOfDate, input.partyType ?? null]);
  const rows: AgingRow[] = r.rows.map((row) => {
    const dueDate = str(row.data["due_date"]) ?? String(row.data["posting_date"] ?? "");
    const ageDays = daysBetween(dueDate, input.asOfDate);
    return {
      partyType: row.party_type, partyId: row.party_id,
      voucherType: row.doctype, voucherId: row.name,
      postingDate: String(row.data["posting_date"] ?? ""), dueDate,
      currency: row.currency,
      outstanding: new Decimal(row.outstanding).toString(),
      outstandingInCompanyCurrency: new Decimal(row.outstanding_company).toString(),
      ageDays, bucket: agingBucket(ageDays),
    };
  });
  const summaryMap = new Map<string, {
    partyType: string; partyId: string; currency: string;
    buckets: Record<AgingBucket, Decimal>; total: Decimal; totalCompany: Decimal;
  }>();
  const totals = { buckets: emptyBuckets(), total: new Decimal(0), totalCompany: new Decimal(0) };
  for (const row of rows) {
    const key = `${row.partyType}|${row.partyId}|${row.currency}`;
    let entry = summaryMap.get(key);
    if (!entry) {
      entry = { partyType: row.partyType, partyId: row.partyId, currency: row.currency,
        buckets: emptyBuckets(), total: new Decimal(0), totalCompany: new Decimal(0) };
      summaryMap.set(key, entry);
    }
    entry.buckets[row.bucket] = entry.buckets[row.bucket].plus(row.outstanding);
    entry.total = entry.total.plus(row.outstanding);
    entry.totalCompany = entry.totalCompany.plus(row.outstandingInCompanyCurrency);
    totals.buckets[row.bucket] = totals.buckets[row.bucket].plus(row.outstanding);
    totals.total = totals.total.plus(row.outstanding);
    totals.totalCompany = totals.totalCompany.plus(row.outstandingInCompanyCurrency);
  }
  return {
    asOfDate: input.asOfDate, rows,
    summary: [...summaryMap.values()].map((e) => ({
      partyType: e.partyType, partyId: e.partyId, currency: e.currency,
      buckets: bucketStrings(e.buckets), total: e.total.toString(),
      totalInCompanyCurrency: e.totalCompany.toString(),
    })),
    totals: {
      buckets: bucketStrings(totals.buckets), total: totals.total.toString(),
      totalInCompanyCurrency: totals.totalCompany.toString(),
    },
  };
}
