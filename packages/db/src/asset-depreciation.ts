import {
  buildDepreciationSchedule, Decimal, KernelError,
  type DepreciationMethod,
} from "@hass/core";
import type { PoolClient } from "pg";
import {
  assetDecOr, assetStr, getAssetRecord, writeAssetEvent,
} from "./asset.js";
import { postGL } from "./gl.js";
import type { DocumentRecord } from "./lifecycle.js";
import { setDocProjection } from "./stock-entry.js";

/** Lịch khấu hao + ghi sổ idempotent (M8-T03, §4.9).
 * Idempotent theo (tenant, asset, schedule_idx) + status pending→posted
 * trong cùng transaction với JE; chạy job 2 lần không nhân đôi. */
export interface ScheduleRow {
  assetName: string; index: number; scheduleDate: string; amount: string;
  accumulatedAfter: string; netBookValueAfter: string; status: string;
  postedVoucher: string | null;
}
interface Row {
  asset_name: string; schedule_idx: number; schedule_date: string;
  amount: string; accumulated_after: string; net_book_value_after: string;
  status: string; posted_voucher: string | null;
}
const COLS = `asset_name, schedule_idx, schedule_date::text, amount::text,
  accumulated_after::text, net_book_value_after::text, status, posted_voucher`;
const toRow = (r: Row): ScheduleRow => ({
  assetName: r.asset_name, index: r.schedule_idx, scheduleDate: r.schedule_date,
  amount: r.amount, accumulatedAfter: r.accumulated_after,
  netBookValueAfter: r.net_book_value_after, status: r.status,
  postedVoucher: r.posted_voucher,
});

export async function listDepreciationSchedule(client: PoolClient,
  tenantId: string, assetName: string): Promise<ScheduleRow[]> {
  const r = await client.query<Row>(
    `SELECT ${COLS} FROM depreciation_schedule
     WHERE tenant_id=$1 AND asset_name=$2 ORDER BY schedule_idx`,
    [tenantId, assetName]);
  return r.rows.map(toRow);
}

/** Sinh (hoặc sinh lại phần pending) lịch từ thông số tài sản hiện tại. */
export async function generateDepreciationSchedule(client: PoolClient,
  tenantId: string, doc: DocumentRecord,
  category: Record<string, unknown>): Promise<ScheduleRow[]> {
  const life = Number(doc.data["useful_life_months"]
    ?? category["useful_life_months"] ?? 0);
  if (!Number.isInteger(life) || life <= 0) {
    throw new KernelError("VALIDATION",
      "Thời gian sử dụng phải là số tháng nguyên > 0",
      { useful_life_months: "> 0" });
  }
  const method = (assetStr(doc.data["depreciation_method"])
    ?? assetStr(category["depreciation_method"])
    ?? "STRAIGHT_LINE") as DepreciationMethod;
  const rows = buildDepreciationSchedule({
    cost: assetDecOr(doc.data["gross_purchase_amount"], "0").toString(),
    salvage: assetDecOr(doc.data["salvage_value"], "0").toString(),
    usefulLifeMonths: life,
    startDate: assetStr(doc.data["available_for_use_date"])
      ?? assetStr(doc.data["purchase_date"]) as string,
    method,
    ratePercent: assetDecOr(
      doc.data["depreciation_rate"] ?? category["depreciation_rate"], "0").toString(),
    periodMonths: Number(doc.data["depreciation_period_months"] ?? 1),
    precision: 2,
    openingAccumulated: assetDecOr(
      doc.data["opening_accumulated_depreciation"], "0").toString(),
  });
  await client.query(
    `DELETE FROM depreciation_schedule WHERE tenant_id=$1 AND asset_name=$2
       AND status='pending'`, [tenantId, doc.name]);
  for (const row of rows) {
    await client.query(
      `INSERT INTO depreciation_schedule (tenant_id, asset_name, schedule_idx,
         schedule_date, amount, accumulated_after, net_book_value_after)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (tenant_id, asset_name, schedule_idx) DO NOTHING`,
      [tenantId, doc.name, row.index, row.date, row.amount,
       row.accumulatedAfter, row.netBookValueAfter]);
  }
  return listDepreciationSchedule(client, tenantId, doc.name);
}

/** Sinh lại lịch pending sau sửa chữa vốn hóa/điều chỉnh giá trị:
 * phần còn khấu hao = NBV hiện tại - salvage, trải trên số kỳ còn lại. */
export async function regeneratePendingSchedule(client: PoolClient,
  tenantId: string, assetName: string, fromDate: string): Promise<void> {
  const rec = await getAssetRecord(client, tenantId, assetName);
  if (!rec) return;
  const doc = await client.query<{ data: Record<string, unknown> }>(
    `SELECT data FROM document WHERE tenant_id=$1 AND doctype='Asset' AND name=$2`,
    [tenantId, assetName]);
  const data = doc.rows[0]?.data ?? {};
  const pending = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM depreciation_schedule
     WHERE tenant_id=$1 AND asset_name=$2 AND status='pending'`,
    [tenantId, assetName]);
  const periods = Number(pending.rows[0]?.n ?? 0);
  if (periods <= 0) return;
  const maxIdx = await client.query<{ m: number }>(
    `SELECT COALESCE(max(schedule_idx),0) AS m FROM depreciation_schedule
     WHERE tenant_id=$1 AND asset_name=$2 AND status='posted'`,
    [tenantId, assetName]);
  const baseIdx = maxIdx.rows[0]?.m ?? 0;
  const rows = buildDepreciationSchedule({
    cost: rec.cost, salvage: rec.salvageValue,
    usefulLifeMonths: periods, startDate: fromDate,
    method: (assetStr(data["depreciation_method"])
      ?? "STRAIGHT_LINE") as DepreciationMethod,
    ratePercent: assetDecOr(data["depreciation_rate"], "0").toString(),
    periodMonths: 1, precision: 2,
    openingAccumulated: rec.accumulatedDepreciation,
  });
  await client.query(
    `DELETE FROM depreciation_schedule WHERE tenant_id=$1 AND asset_name=$2
       AND status='pending'`, [tenantId, assetName]);
  for (const row of rows) {
    await client.query(
      `INSERT INTO depreciation_schedule (tenant_id, asset_name, schedule_idx,
         schedule_date, amount, accumulated_after, net_book_value_after)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [tenantId, assetName, baseIdx + row.index, row.date, row.amount,
       row.accumulatedAfter, row.netBookValueAfter]);
  }
}

export interface PostedDepreciation {
  assetName: string; index: number; amount: string; voucher: string;
}

/** Job hàng ngày: post mọi dòng pending đến hạn (idempotent). */
export async function postDueDepreciation(client: PoolClient, tenantId: string,
  upToDate: string, assetName?: string): Promise<PostedDepreciation[]> {
  const due = await client.query<Row & {
    company_id: string; expense_id: string; accumulated_id: string;
    cost_center_ref: string | null;
  }>(
    `SELECT s.asset_name, s.schedule_idx, s.schedule_date::text,
       s.amount::text, s.accumulated_after::text,
       s.net_book_value_after::text, s.status, s.posted_voucher,
       a.company_id, a.depreciation_expense_account_id AS expense_id,
       a.accumulated_account_id AS accumulated_id,
       (SELECT d.data->>'cost_center' FROM document d
         WHERE d.tenant_id=s.tenant_id AND d.doctype='Asset'
           AND d.name=s.asset_name) AS cost_center_ref
     FROM depreciation_schedule s
     JOIN asset_record a ON a.tenant_id=s.tenant_id AND a.name=s.asset_name
     WHERE s.tenant_id=$1 AND s.status='pending' AND s.schedule_date<=$2
       AND a.status='in_use'
       AND ($3::text IS NULL OR s.asset_name=$3)
     ORDER BY s.schedule_date, s.asset_name, s.schedule_idx
     FOR UPDATE OF s SKIP LOCKED`,
    [tenantId, upToDate, assetName ?? null]);
  const posted: PostedDepreciation[] = [];
  for (const row of due.rows) {
    const voucher = `${row.asset_name}-${row.schedule_idx}`;
    const amount = new Decimal(row.amount);
    if (amount.gt(0)) {
      let costCenterId: string | undefined;
      if (row.cost_center_ref) {
        const { resolveCostCenter } = await import("./dimensions.js");
        costCenterId = (await resolveCostCenter(
          client, tenantId, row.company_id, row.cost_center_ref)).id;
      }
      await postGL(client, tenantId, {
        companyId: row.company_id, postingDate: row.schedule_date,
        voucherType: "Depreciation Schedule", voucherId: voucher,
      }, [
        { accountId: row.expense_id, debit: amount.toString(), against: row.asset_name,
          ...(costCenterId ? { costCenterId } : {}) },
        { accountId: row.accumulated_id, credit: amount.toString(), against: row.asset_name },
      ]);
    }
    const upd = await client.query(
      `UPDATE depreciation_schedule SET status='posted', posted_voucher=$4
       WHERE tenant_id=$1 AND asset_name=$2 AND schedule_idx=$3
         AND status='pending'`,
      [tenantId, row.asset_name, row.schedule_idx, voucher]);
    if ((upd.rowCount ?? 0) === 0) continue;
    await client.query(
      `UPDATE asset_record SET accumulated_depreciation=$3, updated_at=now()
       WHERE tenant_id=$1 AND name=$2`,
      [tenantId, row.asset_name, row.accumulated_after]);
    const docRow = await client.query<{ id: string; data: Record<string, unknown> }>(
      `SELECT id, data FROM document WHERE tenant_id=$1
         AND doctype='Asset' AND name=$2`, [tenantId, row.asset_name]);
    if (docRow.rows[0]) {
      await setDocProjection(client, {
        id: docRow.rows[0].id, tenantId, doctype: "Asset", name: row.asset_name,
        docstatus: 1, version: 0, ownerId: "", amendedFrom: null,
        data: docRow.rows[0].data, custom: {},
      }, {
        accumulated_depreciation: row.accumulated_after,
        net_book_value: row.net_book_value_after,
      });
    }
    await writeAssetEvent(client, tenantId, {
      assetName: row.asset_name, eventType: "Khấu hao kỳ",
      eventDate: row.schedule_date, voucherType: "Depreciation Schedule",
      voucherId: voucher, amount: amount.toString(),
    });
    posted.push({ assetName: row.asset_name, index: row.schedule_idx,
      amount: amount.toString(), voucher });
  }
  return posted;
}
