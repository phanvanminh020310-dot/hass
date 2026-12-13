import { Decimal, KernelError } from "@hass/core";
import type { PoolClient } from "pg";
import {
  assetDec, assetDecOr, assetStr, getAssetRecord, requireAsset, writeAssetEvent,
} from "./asset.js";
import { postGL, reverseGL } from "./gl.js";
import { registerHooks, type DocumentRecord } from "./lifecycle.js";
import { resolveStockCompany, setDocProjection } from "./stock-entry.js";

/** Vận hành tài sản: điều chuyển (M8-T04) — lịch sử asset_event append-only,
 * bản chiếu asset_record + document Asset cập nhật cùng transaction. */
export async function assertSiteOfCompany(client: PoolClient, tenantId: string,
  companyId: string, siteName: string | undefined): Promise<void> {
  if (!siteName) return;
  const r = await client.query(
    `SELECT 1 FROM site WHERE tenant_id=$1 AND company_id=$2 AND name=$3`,
    [tenantId, companyId, siteName]);
  if (r.rows.length === 0) {
    throw new KernelError("VALIDATION",
      `Chi nhánh không tồn tại thuộc công ty: ${siteName}`,
      { to_location: siteName });
  }
}

export async function applyAssetMovement(client: PoolClient, tenantId: string,
  input: { assetName: string; companyId: string; date: string;
    toLocation?: string; toCustodian?: string;
    voucherType: string; voucherId: string }): Promise<{
    fromLocation: string | null; fromCustodian: string | null }> {
  const rec = await requireAsset(client, tenantId, input.assetName);
  if (rec.status !== "in_use") {
    throw new KernelError("DOCSTATUS_INVALID",
      `Tài sản ${input.assetName} không ở trạng thái đang sử dụng`);
  }
  await assertSiteOfCompany(client, tenantId, input.companyId, input.toLocation);
  const toLocation = input.toLocation ?? rec.location;
  const toCustodian = input.toCustodian ?? rec.custodian;
  await client.query(
    `UPDATE asset_record SET location=$3, custodian=$4, updated_at=now()
     WHERE tenant_id=$1 AND name=$2`,
    [tenantId, input.assetName, toLocation, toCustodian]);
  const docRow = await client.query<{ id: string; data: Record<string, unknown> }>(
    `SELECT id, data FROM document WHERE tenant_id=$1
       AND doctype='Asset' AND name=$2`, [tenantId, input.assetName]);
  if (docRow.rows[0]) {
    await setDocProjection(client, {
      id: docRow.rows[0].id, tenantId, doctype: "Asset", name: input.assetName,
      docstatus: 1, version: 0, ownerId: "", amendedFrom: null,
      data: docRow.rows[0].data, custom: {},
    }, { location: toLocation, custodian: toCustodian });
  }
  await writeAssetEvent(client, tenantId, {
    assetName: input.assetName, eventType: "Điều chuyển", eventDate: input.date,
    voucherType: input.voucherType, voucherId: input.voucherId,
    fromLocation: rec.location, toLocation,
    fromCustodian: rec.custodian, toCustodian,
  });
  return { fromLocation: rec.location, fromCustodian: rec.custodian };
}

async function submitMovement(doc: DocumentRecord, client: PoolClient): Promise<void> {
  const company = await resolveStockCompany(client, doc.tenantId, doc.data["company"]);
  const toLocation = assetStr(doc.data["to_location"]);
  const toCustodian = assetStr(doc.data["to_custodian"]);
  const result = await applyAssetMovement(client, doc.tenantId, {
    assetName: assetStr(doc.data["asset"]) as string,
    companyId: company.id,
    date: assetStr(doc.data["movement_date"]) as string,
    ...(toLocation ? { toLocation } : {}),
    ...(toCustodian ? { toCustodian } : {}),
    voucherType: "Asset Movement", voucherId: doc.name,
  });
  await setDocProjection(client, doc, {
    from_location: result.fromLocation, from_custodian: result.fromCustodian,
  });
}

async function cancelMovement(doc: DocumentRecord, client: PoolClient): Promise<void> {
  const company = await resolveStockCompany(client, doc.tenantId, doc.data["company"]);
  const assetName = assetStr(doc.data["asset"]) as string;
  const rec = await getAssetRecord(client, doc.tenantId, assetName);
  if (!rec) return;
  const fromLocation = assetStr(doc.data["from_location"]);
  const fromCustodian = assetStr(doc.data["from_custodian"]);
  await applyAssetMovement(client, doc.tenantId, {
    assetName, companyId: company.id,
    date: assetStr(doc.data["movement_date"]) as string,
    ...(fromLocation ? { toLocation: fromLocation } : {}),
    ...(fromCustodian ? { toCustodian: fromCustodian } : {}),
    voucherType: "Asset Movement Cancel", voucherId: doc.name,
  });
}

export function registerAssetOpsHooks(): void {
  registerHooks("Asset Movement", {
    onSubmit: submitMovement, onCancel: cancelMovement,
  });
  registerHooks("Asset Maintenance", { onSubmit: submitMaintenance });
  registerHooks("Asset Repair", { onSubmit: submitRepair, onCancel: cancelRepair });
  registerHooks("Asset Value Adjustment", {
    onSubmit: submitValueAdjustment, onCancel: cancelValueAdjustment,
  });
  registerHooks("Asset Stocktake", { onSubmit: submitStocktake });
}

/** Bảo trì/sửa chữa/điều chỉnh giá trị (M8-T05). */
async function submitMaintenance(doc: DocumentRecord, client: PoolClient): Promise<void> {
  const rec = await requireAsset(client, doc.tenantId, assetStr(doc.data["asset"]));
  if (rec.status !== "in_use") throw new KernelError("DOCSTATUS_INVALID",
    "Chỉ bảo trì tài sản đang sử dụng");
  await writeAssetEvent(client, doc.tenantId, {
    assetName: rec.name, eventType: "Bảo trì",
    eventDate: assetStr(doc.data["maintenance_date"]) as string,
    voucherType: "Asset Maintenance", voucherId: doc.name,
    amount: assetDecOr(doc.data["cost"], "0").toString(),
    details: { nextDueDate: assetStr(doc.data["next_due_date"]) ?? null,
      type: assetStr(doc.data["maintenance_type"]) ?? null },
  });
}

async function adjustAssetCost(client: PoolClient, tenantId: string,
  assetName: string, delta: Decimal, fromDate: string): Promise<void> {
  await client.query(
    `UPDATE asset_record SET cost=cost+$3, updated_at=now()
     WHERE tenant_id=$1 AND name=$2`, [tenantId, assetName, delta.toString()]);
  const rec = await requireAsset(client, tenantId, assetName);
  const docRow = await client.query<{ id: string; data: Record<string, unknown> }>(
    `SELECT id, data FROM document WHERE tenant_id=$1
       AND doctype='Asset' AND name=$2`, [tenantId, assetName]);
  if (docRow.rows[0]) {
    await setDocProjection(client, {
      id: docRow.rows[0].id, tenantId, doctype: "Asset", name: assetName,
      docstatus: 1, version: 0, ownerId: "", amendedFrom: null,
      data: docRow.rows[0].data, custom: {},
    }, { gross_purchase_amount: rec.cost, net_book_value: rec.netBookValue });
  }
  const { regeneratePendingSchedule } = await import("./asset-depreciation.js");
  await regeneratePendingSchedule(client, tenantId, assetName, fromDate);
}

async function submitRepair(doc: DocumentRecord, client: PoolClient): Promise<void> {
  const tenantId = doc.tenantId;
  const company = await resolveStockCompany(client, tenantId, doc.data["company"]);
  const rec = await requireAsset(client, tenantId, assetStr(doc.data["asset"]));
  if (rec.status !== "in_use") throw new KernelError("DOCSTATUS_INVALID",
    "Chỉ sửa chữa tài sản đang sử dụng");
  const cost = assetDec(doc.data["cost"], "cost");
  if (cost.lte(0)) throw new KernelError("VALIDATION", "Chi phí sửa chữa phải > 0",
    { cost: "> 0" });
  const capitalize = doc.data["capitalize"] === true;
  const date = assetStr(doc.data["repair_date"]) as string;
  const { findAccount } = await import("./accounts.js");
  const debitRef = capitalize ? "2110"
    : assetStr(doc.data["expense_account"]) ?? "6420";
  const debit = await findAccount(client, tenantId, company.id, debitRef);
  const credit = await findAccount(client, tenantId, company.id,
    assetStr(doc.data["payment_account"]) ?? "3310");
  const supplier = assetStr(doc.data["supplier"]);
  await postGL(client, tenantId, {
    companyId: company.id, postingDate: date,
    voucherType: "Asset Repair", voucherId: doc.name,
  }, [
    { accountId: debit.id, debit: cost.toString(), against: rec.name },
    { accountId: credit.id, credit: cost.toString(),
      ...(supplier ? { partyType: "Supplier", partyId: supplier } : {}),
      against: rec.name },
  ]);
  if (capitalize) await adjustAssetCost(client, tenantId, rec.name, cost, date);
  await writeAssetEvent(client, tenantId, {
    assetName: rec.name,
    eventType: capitalize ? "Sửa chữa vốn hóa" : "Sửa chữa chi phí",
    eventDate: date, voucherType: "Asset Repair", voucherId: doc.name,
    amount: cost.toString(),
  });
}

async function cancelRepair(doc: DocumentRecord, client: PoolClient): Promise<void> {
  const company = await resolveStockCompany(client, doc.tenantId, doc.data["company"]);
  const date = assetStr(doc.data["repair_date"]) as string;
  await reverseGL(client, doc.tenantId, {
    companyId: company.id, postingDate: date,
    voucherType: "Asset Repair", voucherId: doc.name,
  }, date);
  if (doc.data["capitalize"] === true) {
    await adjustAssetCost(client, doc.tenantId,
      assetStr(doc.data["asset"]) as string,
      assetDec(doc.data["cost"], "cost").negated(), date);
  }
}

async function submitValueAdjustment(doc: DocumentRecord, client: PoolClient): Promise<void> {
  const tenantId = doc.tenantId;
  const company = await resolveStockCompany(client, tenantId, doc.data["company"]);
  const rec = await requireAsset(client, tenantId, assetStr(doc.data["asset"]));
  if (rec.status !== "in_use") throw new KernelError("DOCSTATUS_INVALID",
    "Chỉ điều chỉnh tài sản đang sử dụng");
  const amount = assetDec(doc.data["adjustment_amount"], "adjustment_amount");
  if (amount.isZero()) throw new KernelError("VALIDATION",
    "Số tiền điều chỉnh phải khác 0", { adjustment_amount: "≠ 0" });
  const newCost = new Decimal(rec.cost).plus(amount);
  if (newCost.lt(new Decimal(rec.accumulatedDepreciation).plus(rec.salvageValue))) {
    throw new KernelError("VALIDATION",
      "Nguyên giá sau điều chỉnh thấp hơn hao mòn + giá trị thanh lý",
      { adjustment_amount: "Quá thấp" });
  }
  const date = assetStr(doc.data["adjustment_date"]) as string;
  const { findAccount } = await import("./accounts.js");
  const fixed = await findAccount(client, tenantId, company.id, "2110");
  const counter = await findAccount(client, tenantId, company.id,
    assetStr(doc.data["counter_account"]) ?? "4210");
  const abs = amount.abs().toString();
  await postGL(client, tenantId, {
    companyId: company.id, postingDate: date,
    voucherType: "Asset Value Adjustment", voucherId: doc.name,
  }, amount.gt(0) ? [
    { accountId: fixed.id, debit: abs, against: rec.name },
    { accountId: counter.id, credit: abs, against: rec.name },
  ] : [
    { accountId: counter.id, debit: abs, against: rec.name },
    { accountId: fixed.id, credit: abs, against: rec.name },
  ]);
  await adjustAssetCost(client, tenantId, rec.name, amount, date);
  await writeAssetEvent(client, tenantId, {
    assetName: rec.name, eventType: "Điều chỉnh giá trị", eventDate: date,
    voucherType: "Asset Value Adjustment", voucherId: doc.name,
    amount: amount.toString(),
    details: { reason: assetStr(doc.data["reason"]) ?? null },
  });
}

async function cancelValueAdjustment(doc: DocumentRecord, client: PoolClient): Promise<void> {
  const company = await resolveStockCompany(client, doc.tenantId, doc.data["company"]);
  const date = assetStr(doc.data["adjustment_date"]) as string;
  await reverseGL(client, doc.tenantId, {
    companyId: company.id, postingDate: date,
    voucherType: "Asset Value Adjustment", voucherId: doc.name,
  }, date);
  await adjustAssetCost(client, doc.tenantId,
    assetStr(doc.data["asset"]) as string,
    assetDec(doc.data["adjustment_amount"], "adjustment_amount").negated(), date);
}

/** Kiểm kê tài sản + báo cáo sổ tài sản (M8-T07). */
async function submitStocktake(doc: DocumentRecord, client: PoolClient): Promise<void> {
  const { listChildren } = await import("./child.js");
  const lines = await listChildren(client, doc.tenantId, doc.id, "items");
  if (lines.length === 0) throw new KernelError("VALIDATION",
    "Phiếu kiểm kê chưa có dòng tài sản", { items: "Bắt buộc" });
  let counted = 0; let missing = 0;
  for (const line of lines) {
    const rec = await requireAsset(client, doc.tenantId, assetStr(line.data["asset"]));
    const found = line.data["counted"] === true;
    if (found) counted += 1; else missing += 1;
    await writeAssetEvent(client, doc.tenantId, {
      assetName: rec.name, eventType: "Kiểm kê",
      eventDate: assetStr(doc.data["stocktake_date"]) as string,
      voucherType: "Asset Stocktake", voucherId: doc.name,
      details: { counted: found,
        condition: assetStr(line.data["condition"]) ?? null,
        actualLocation: assetStr(line.data["actual_location"]) ?? null,
        actualCustodian: assetStr(line.data["actual_custodian"]) ?? null },
    });
  }
  await setDocProjection(client, doc, {
    total_counted: counted, total_missing: missing,
  });
}

export interface AssetRegisterSummary {
  inUseCount: number; disposedCount: number;
  totalCost: string; totalAccumulated: string; totalNetBookValue: string;
}
export async function assetRegisterSummary(client: PoolClient,
  tenantId: string): Promise<AssetRegisterSummary> {
  const r = await client.query<{
    in_use: string; disposed: string; cost: string;
    accumulated: string; nbv: string;
  }>(
    `SELECT count(*) FILTER (WHERE status='in_use')::text AS in_use,
       count(*) FILTER (WHERE status='disposed')::text AS disposed,
       COALESCE(sum(cost) FILTER (WHERE status='in_use'),0)::text AS cost,
       COALESCE(sum(accumulated_depreciation)
         FILTER (WHERE status='in_use'),0)::text AS accumulated,
       COALESCE(sum(cost-accumulated_depreciation)
         FILTER (WHERE status='in_use'),0)::text AS nbv
     FROM asset_record WHERE tenant_id=$1`, [tenantId]);
  const row = r.rows[0];
  return {
    inUseCount: Number(row?.in_use ?? 0),
    disposedCount: Number(row?.disposed ?? 0),
    totalCost: row?.cost ?? "0", totalAccumulated: row?.accumulated ?? "0",
    totalNetBookValue: row?.nbv ?? "0",
  };
}
