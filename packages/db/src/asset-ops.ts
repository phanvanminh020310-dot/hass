import { KernelError } from "@hass/core";
import type { PoolClient } from "pg";
import {
  assetStr, getAssetRecord, requireAsset, writeAssetEvent,
} from "./asset.js";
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
}
