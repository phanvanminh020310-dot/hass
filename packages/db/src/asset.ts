import { Decimal, KernelError } from "@hass/core";
import type { PoolClient } from "pg";
import { findAccount } from "./accounts.js";
import { postGL, reverseGL } from "./gl.js";
import { registerHooks, type DocumentRecord } from "./lifecycle.js";
import { resolveStockCompany, setDocProjection } from "./stock-entry.js";

/** Tài sản cố định (M8, §4.9): document kernel + asset_record bản chiếu,
 * GL cùng transaction (P4), sự kiện append-only asset_event (P2). */
export const assetStr = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 ? v : undefined;
export function assetDec(v: unknown, field: string): Decimal {
  if (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v)) return new Decimal(v);
  if (typeof v === "number" && Number.isFinite(v)) return new Decimal(String(v));
  throw new KernelError("VALIDATION", `Giá trị không hợp lệ: ${field}`, { [field]: "Số decimal" });
}
export const assetDecOr = (v: unknown, fallback: string): Decimal =>
  v === undefined || v === null || v === "" ? new Decimal(fallback) : assetDec(v, "amount");

export interface AssetRecord {
  name: string; companyId: string; category: string; status: string;
  cost: string; salvageValue: string; accumulatedDepreciation: string;
  netBookValue: string; location: string | null; custodian: string | null;
  supplier: string | null; purchaseInvoice: string | null;
  purchaseDate: string; availableForUseDate: string;
}
interface AssetRow {
  name: string; company_id: string; category: string; status: string;
  cost: string; salvage_value: string; accumulated_depreciation: string;
  location: string | null; custodian: string | null; supplier: string | null;
  purchase_invoice: string | null; purchase_date: string;
  available_for_use_date: string;
}
const ASSET_COLS = `name, company_id, category, status, cost::text,
  salvage_value::text, accumulated_depreciation::text, location, custodian,
  supplier, purchase_invoice, purchase_date::text, available_for_use_date::text`;
function toAsset(r: AssetRow): AssetRecord {
  return { name: r.name, companyId: r.company_id, category: r.category,
    status: r.status, cost: r.cost, salvageValue: r.salvage_value,
    accumulatedDepreciation: r.accumulated_depreciation,
    netBookValue: new Decimal(r.cost).minus(r.accumulated_depreciation).toFixed(4),
    location: r.location, custodian: r.custodian, supplier: r.supplier,
    purchaseInvoice: r.purchase_invoice, purchaseDate: r.purchase_date,
    availableForUseDate: r.available_for_use_date };
}
export async function getAssetRecord(client: PoolClient, tenantId: string,
  name: string): Promise<AssetRecord | null> {
  const r = await client.query<AssetRow>(
    `SELECT ${ASSET_COLS} FROM asset_record WHERE tenant_id=$1 AND name=$2`,
    [tenantId, name]);
  return r.rows[0] ? toAsset(r.rows[0]) : null;
}
export async function requireAsset(client: PoolClient, tenantId: string,
  name: string | undefined): Promise<AssetRecord> {
  if (!name) throw new KernelError("VALIDATION", "Thiếu tài sản", { asset: "Bắt buộc" });
  const rec = await getAssetRecord(client, tenantId, name);
  if (!rec) throw new KernelError("NOT_FOUND", `Tài sản không tồn tại: ${name}`, { asset: name });
  return rec;
}
export async function listAssetRecords(client: PoolClient, tenantId: string,
  filter: { companyId?: string; status?: string } = {}): Promise<AssetRecord[]> {
  const r = await client.query<AssetRow>(
    `SELECT ${ASSET_COLS} FROM asset_record WHERE tenant_id=$1
       AND ($2::uuid IS NULL OR company_id=$2)
       AND ($3::text IS NULL OR status=$3) ORDER BY name`,
    [tenantId, filter.companyId ?? null, filter.status ?? null]);
  return r.rows.map(toAsset);
}
export async function writeAssetEvent(client: PoolClient, tenantId: string,
  e: { assetName: string; eventType: string; eventDate: string;
    voucherType?: string; voucherId?: string; fromLocation?: string | null;
    toLocation?: string | null; fromCustodian?: string | null;
    toCustodian?: string | null; amount?: string;
    details?: Record<string, unknown> }): Promise<void> {
  await client.query(
    `INSERT INTO asset_event (tenant_id, asset_name, event_type, event_date,
       voucher_type, voucher_id, from_location, to_location, from_custodian,
       to_custodian, amount, details)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [tenantId, e.assetName, e.eventType, e.eventDate, e.voucherType ?? null,
     e.voucherId ?? null, e.fromLocation ?? null, e.toLocation ?? null,
     e.fromCustodian ?? null, e.toCustodian ?? null, e.amount ?? null,
     JSON.stringify(e.details ?? {})]);
}
export async function listAssetEvents(client: PoolClient, tenantId: string,
  assetName: string): Promise<Record<string, unknown>[]> {
  const r = await client.query(
    `SELECT event_type, event_date::text AS event_date, voucher_type,
       voucher_id, from_location, to_location, from_custodian, to_custodian,
       amount::text AS amount, details, created_at
     FROM asset_event WHERE tenant_id=$1 AND asset_name=$2
     ORDER BY created_at, id`, [tenantId, assetName]);
  return r.rows as Record<string, unknown>[];
}

interface CategoryData { [k: string]: unknown }
export async function findAssetCategory(client: PoolClient, tenantId: string,
  name: string | undefined): Promise<CategoryData> {
  if (!name) throw new KernelError("VALIDATION", "Thiếu nhóm tài sản", { asset_category: "Bắt buộc" });
  const r = await client.query<{ data: CategoryData; docstatus: number }>(
    `SELECT data, docstatus FROM document
     WHERE tenant_id=$1 AND doctype='Asset Category' AND name=$2`, [tenantId, name]);
  const row = r.rows[0];
  if (!row || row.docstatus !== 1) {
    throw new KernelError("VALIDATION",
      `Nhóm tài sản chưa ghi sổ hoặc không tồn tại: ${name}`, { asset_category: name });
  }
  return row.data;
}
export async function assetAccounts(client: PoolClient, tenantId: string,
  companyId: string, category: CategoryData) {
  const fixed = await findAccount(client, tenantId, companyId,
    assetStr(category["fixed_asset_account"]) ?? "2110");
  const accumulated = await findAccount(client, tenantId, companyId,
    assetStr(category["accumulated_depreciation_account"]) ?? "2140");
  const expense = await findAccount(client, tenantId, companyId,
    assetStr(category["depreciation_expense_account"]) ?? "6350");
  return { fixed, accumulated, expense };
}

async function submitAsset(doc: DocumentRecord, client: PoolClient): Promise<void> {
  const tenantId = doc.tenantId;
  const company = await resolveStockCompany(client, tenantId, doc.data["company"]);
  const category = await findAssetCategory(client, tenantId,
    assetStr(doc.data["asset_category"]));
  const cost = assetDec(doc.data["gross_purchase_amount"], "gross_purchase_amount");
  const salvage = assetDecOr(doc.data["salvage_value"], "0");
  const opening = assetDecOr(doc.data["opening_accumulated_depreciation"], "0");
  if (cost.lte(0)) throw new KernelError("VALIDATION", "Nguyên giá phải > 0",
    { gross_purchase_amount: "> 0" });
  if (salvage.lt(0) || salvage.gt(cost)) throw new KernelError("VALIDATION",
    "Giá trị thanh lý phải từ 0 đến nguyên giá", { salvage_value: "0..nguyên giá" });
  if (opening.lt(0) || opening.gt(cost.minus(salvage))) {
    throw new KernelError("VALIDATION", "Hao mòn đầu kỳ vượt giá trị khấu hao được",
      { opening_accumulated_depreciation: "Vượt giới hạn" });
  }
  const purchaseDate = assetStr(doc.data["purchase_date"]) as string;
  const available = assetStr(doc.data["available_for_use_date"]) ?? purchaseDate;
  const supplier = assetStr(doc.data["supplier"]);
  const piName = assetStr(doc.data["purchase_invoice"]);
  let creditRef = "3310";
  if (piName) {
    const pi = await client.query<{ id: string; docstatus: number }>(
      `SELECT id, docstatus FROM document WHERE tenant_id=$1
         AND doctype='Purchase Invoice' AND name=$2`, [tenantId, piName]);
    if (!pi.rows[0] || pi.rows[0].docstatus !== 1) {
      throw new KernelError("VALIDATION",
        `Hóa đơn mua chưa ghi sổ: ${piName}`, { purchase_invoice: piName });
    }
    creditRef = "3311";
    await client.query(
      `INSERT INTO document_link (tenant_id, from_doctype, from_id, to_doctype, to_id, amount)
       VALUES ($1,'Purchase Invoice',$2,'Asset',$3,$4)`,
      [tenantId, pi.rows[0].id, doc.id, cost.toString()]);
  }
  const accounts = await assetAccounts(client, tenantId, company.id, category);
  const against = supplier ?? piName;
  const credit = await findAccount(client, tenantId, company.id, creditRef);
  await postGL(client, tenantId, {
    companyId: company.id, postingDate: purchaseDate,
    voucherType: "Asset", voucherId: doc.name,
  }, [
    { accountId: accounts.fixed.id, debit: cost.toString(),
      ...(against ? { against } : {}) },
    { accountId: credit.id, credit: cost.toString(),
      ...(supplier ? { partyType: "Supplier", partyId: supplier } : {}),
      against: doc.name },
  ]);
  await client.query(
    `INSERT INTO asset_record (tenant_id, document_id, name, company_id, category,
       status, cost, salvage_value, accumulated_depreciation, purchase_date,
       available_for_use_date, location, custodian, supplier, purchase_invoice,
       fixed_asset_account_id, accumulated_account_id, depreciation_expense_account_id)
     VALUES ($1,$2,$3,$4,$5,'in_use',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
     ON CONFLICT (tenant_id, name) DO UPDATE SET status='in_use',
       cost=EXCLUDED.cost, salvage_value=EXCLUDED.salvage_value,
       accumulated_depreciation=EXCLUDED.accumulated_depreciation,
       location=EXCLUDED.location, custodian=EXCLUDED.custodian,
       updated_at=now()`,
    [tenantId, doc.id, doc.name, company.id, assetStr(doc.data["asset_category"]),
     cost.toString(), salvage.toString(), opening.toString(), purchaseDate,
     available, assetStr(doc.data["location"]) ?? null,
     assetStr(doc.data["custodian"]) ?? null, supplier ?? null, piName ?? null,
     accounts.fixed.id, accounts.accumulated.id, accounts.expense.id]);
  const { generateDepreciationSchedule } = await import("./asset-depreciation.js");
  await generateDepreciationSchedule(client, tenantId, doc, category);
  await writeAssetEvent(client, tenantId, {
    assetName: doc.name, eventType: "Ghi nhận tài sản", eventDate: purchaseDate,
    voucherType: "Asset", voucherId: doc.name, amount: cost.toString(),
    toLocation: assetStr(doc.data["location"]) ?? null,
    toCustodian: assetStr(doc.data["custodian"]) ?? null,
    details: { purchaseInvoice: piName ?? null },
  });
  await setDocProjection(client, doc, {
    status: "Đang sử dụng",
    accumulated_depreciation: opening.toString(),
    net_book_value: cost.minus(opening).toString(),
  });
}

async function cancelAsset(doc: DocumentRecord, client: PoolClient): Promise<void> {
  const tenantId = doc.tenantId;
  const rec = await getAssetRecord(client, tenantId, doc.name);
  if (rec?.status === "disposed") {
    throw new KernelError("DOCSTATUS_INVALID", "Tài sản đã thanh lý, không hủy ghi nhận được");
  }
  const posted = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM depreciation_schedule
     WHERE tenant_id=$1 AND asset_name=$2 AND status='posted'`,
    [tenantId, doc.name]);
  if (Number(posted.rows[0]?.n ?? 0) > 0) {
    throw new KernelError("LINKED_DOCUMENTS",
      "Tài sản đã có khấu hao ghi sổ; hủy các kỳ khấu hao trước");
  }
  const company = await resolveStockCompany(client, tenantId, doc.data["company"]);
  await reverseGL(client, tenantId, {
    companyId: company.id,
    postingDate: assetStr(doc.data["purchase_date"]) as string,
    voucherType: "Asset", voucherId: doc.name,
  }, assetStr(doc.data["purchase_date"]) as string);
  await client.query(
    `UPDATE asset_record SET status='cancelled', updated_at=now()
     WHERE tenant_id=$1 AND name=$2`, [tenantId, doc.name]);
  await client.query(
    `UPDATE depreciation_schedule SET status='cancelled'
     WHERE tenant_id=$1 AND asset_name=$2 AND status='pending'`,
    [tenantId, doc.name]);
  await setDocProjection(client, doc, { status: "Đã hủy" });
}

export function registerAssetHooks(): void {
  registerHooks("Asset", { onSubmit: submitAsset, onCancel: cancelAsset });
}

export * from "./asset-depreciation.js";
