import { Decimal, KernelError } from "@hass/core";
import type { PoolClient } from "pg";

function label(name: string): string {
  return name.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d").replace(/Đ/g, "D")
    .replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "node";
}

export async function createUom(client: PoolClient, tenantId: string, input: {
  name: string; symbol?: string;
}): Promise<{ id: string; name: string }> {
  const r = await client.query<{ id: string }>(
    `INSERT INTO uom (tenant_id, name, symbol) VALUES ($1,$2,$3)
     ON CONFLICT (tenant_id, name) DO UPDATE SET symbol=EXCLUDED.symbol RETURNING id`,
    [tenantId, input.name, input.symbol ?? null]);
  return { id: r.rows[0]?.id ?? "", name: input.name };
}
export async function listUoms(client: PoolClient, tenantId: string): Promise<string[]> {
  const r = await client.query<{ name: string }>(
    "SELECT name FROM uom WHERE tenant_id=$1 ORDER BY name", [tenantId]);
  return r.rows.map((x) => x.name);
}
export async function createUomConversion(client: PoolClient, tenantId: string, input: {
  fromUom: string; toUom: string; factor: string;
}): Promise<void> {
  if (new Decimal(input.factor).lte(0)) {
    throw new KernelError("VALIDATION", "Hệ số chuyển đổi phải > 0", { factor: "> 0" });
  }
  await client.query(
    `INSERT INTO uom_conversion (tenant_id, from_uom, to_uom, factor) VALUES ($1,$2,$3,$4)
     ON CONFLICT (tenant_id, from_uom, to_uom) DO UPDATE SET factor=EXCLUDED.factor`,
    [tenantId, input.fromUom, input.toUom, input.factor]);
}
/** Chuyển số lượng giữa UoM: trực tiếp hoặc nghịch đảo, Decimal chính xác. */
export async function convertQty(
  client: PoolClient, tenantId: string, qty: string, fromUom: string, toUom: string,
): Promise<string> {
  if (fromUom === toUom) return new Decimal(qty).toString();
  const direct = await client.query<{ factor: string }>(
    "SELECT factor::text FROM uom_conversion WHERE tenant_id=$1 AND from_uom=$2 AND to_uom=$3",
    [tenantId, fromUom, toUom]);
  if (direct.rows[0]) return new Decimal(qty).times(direct.rows[0].factor).toString();
  const inverse = await client.query<{ factor: string }>(
    "SELECT factor::text FROM uom_conversion WHERE tenant_id=$1 AND from_uom=$2 AND to_uom=$3",
    [tenantId, toUom, fromUom]);
  if (inverse.rows[0]) return new Decimal(qty).div(inverse.rows[0].factor).toString();
  throw new KernelError("VALIDATION",
    `Chưa cấu hình chuyển đổi ${fromUom} → ${toUom}`, { uom: "Thiếu hệ số chuyển đổi" });
}

export interface ItemGroupRecord { id: string; name: string; parentId: string | null; path: string }
export async function createItemGroup(client: PoolClient, tenantId: string, input: {
  name: string; parentId?: string;
}): Promise<ItemGroupRecord> {
  let path = label(input.name);
  if (input.parentId) {
    const parent = await client.query<{ path: string }>(
      "SELECT path::text FROM item_group WHERE tenant_id=$1 AND id=$2", [tenantId, input.parentId]);
    if (!parent.rows[0]) throw new KernelError("VALIDATION", "Nhóm cha không tồn tại", { parentId: "Không tồn tại" });
    path = `${parent.rows[0].path}.${path}`;
  }
  const r = await client.query<{ id: string; path: string }>(
    `INSERT INTO item_group (tenant_id, name, parent_id, path) VALUES ($1,$2,$3,$4::ltree)
     ON CONFLICT (tenant_id, name) DO UPDATE SET parent_id=EXCLUDED.parent_id, path=EXCLUDED.path
     RETURNING id, path::text`,
    [tenantId, input.name, input.parentId ?? null, path]);
  return { id: r.rows[0]?.id ?? "", name: input.name,
    parentId: input.parentId ?? null, path: r.rows[0]?.path ?? path };
}
export async function listItemGroups(client: PoolClient, tenantId: string): Promise<ItemGroupRecord[]> {
  const r = await client.query<{ id: string; name: string; parent_id: string | null; path: string }>(
    "SELECT id, name, parent_id, path::text FROM item_group WHERE tenant_id=$1 ORDER BY path", [tenantId]);
  return r.rows.map((x) => ({ id: x.id, name: x.name, parentId: x.parent_id, path: x.path }));
}

export interface ItemRecord {
  id: string; itemCode: string; name: string; itemGroup: string | null;
  stockUom: string; isStockItem: boolean; valuationMethod: string;
  allowNegativeStock: boolean; hasBatchNo: boolean; hasSerialNo: boolean;
  incomeAccount: string | null; expenseAccount: string | null; disabled: boolean;
}
export async function createItem(client: PoolClient, tenantId: string, input: {
  itemCode: string; name: string; itemGroup?: string; stockUom?: string;
  isStockItem?: boolean; valuationMethod?: string; allowNegativeStock?: boolean;
  hasBatchNo?: boolean; hasSerialNo?: boolean;
  inspectionRequiredBeforePurchase?: boolean;
  inspectionRequiredBeforeDelivery?: boolean;
  incomeAccount?: string; expenseAccount?: string;
}): Promise<ItemRecord> {
  let groupId: string | null = null;
  if (input.itemGroup) {
    const g = await client.query<{ id: string }>(
      "SELECT id FROM item_group WHERE tenant_id=$1 AND name=$2", [tenantId, input.itemGroup]);
    groupId = g.rows[0]?.id ?? (await createItemGroup(client, tenantId, { name: input.itemGroup })).id;
  }
  const r = await client.query<{ id: string }>(
    `INSERT INTO item (tenant_id, item_code, name, item_group_id, stock_uom, is_stock_item,
       valuation_method, allow_negative_stock, income_account, expense_account,
       has_batch_no, has_serial_no, inspection_required_before_purchase,
       inspection_required_before_delivery)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     ON CONFLICT (tenant_id, item_code) DO UPDATE SET name=EXCLUDED.name,
       item_group_id=EXCLUDED.item_group_id, stock_uom=EXCLUDED.stock_uom,
       is_stock_item=EXCLUDED.is_stock_item, valuation_method=EXCLUDED.valuation_method,
       allow_negative_stock=EXCLUDED.allow_negative_stock,
       income_account=EXCLUDED.income_account, expense_account=EXCLUDED.expense_account,
       has_batch_no=EXCLUDED.has_batch_no, has_serial_no=EXCLUDED.has_serial_no,
       inspection_required_before_purchase=EXCLUDED.inspection_required_before_purchase,
       inspection_required_before_delivery=EXCLUDED.inspection_required_before_delivery
     RETURNING id`,
    [tenantId, input.itemCode, input.name, groupId, input.stockUom ?? "Cái",
     input.isStockItem ?? true, input.valuationMethod ?? "MOVING_AVERAGE",
     input.allowNegativeStock ?? false,
     input.incomeAccount ?? null, input.expenseAccount ?? null,
     input.hasBatchNo ?? false, input.hasSerialNo ?? false,
     input.inspectionRequiredBeforePurchase ?? false,
     input.inspectionRequiredBeforeDelivery ?? false]);
  return { id: r.rows[0]?.id ?? "", itemCode: input.itemCode, name: input.name,
    itemGroup: input.itemGroup ?? null, stockUom: input.stockUom ?? "Cái",
    isStockItem: input.isStockItem ?? true,
    valuationMethod: input.valuationMethod ?? "MOVING_AVERAGE",
    allowNegativeStock: input.allowNegativeStock ?? false,
    hasBatchNo: input.hasBatchNo ?? false, hasSerialNo: input.hasSerialNo ?? false,
    incomeAccount: input.incomeAccount ?? null,
    expenseAccount: input.expenseAccount ?? null, disabled: false };
}
export async function listItems(client: PoolClient, tenantId: string): Promise<ItemRecord[]> {
  const r = await client.query<{
    id: string; item_code: string; name: string; group_name: string | null;
    stock_uom: string; is_stock_item: boolean; valuation_method: string;
    allow_negative_stock: boolean; has_batch_no: boolean; has_serial_no: boolean;
    income_account: string | null; expense_account: string | null; disabled: boolean;
  }>(`SELECT i.*, g.name AS group_name FROM item i
      LEFT JOIN item_group g ON g.id = i.item_group_id
      WHERE i.tenant_id=$1 ORDER BY i.item_code`, [tenantId]);
  return r.rows.map((x) => ({ id: x.id, itemCode: x.item_code, name: x.name,
    itemGroup: x.group_name, stockUom: x.stock_uom, isStockItem: x.is_stock_item,
    valuationMethod: x.valuation_method, allowNegativeStock: x.allow_negative_stock,
    hasBatchNo: x.has_batch_no, hasSerialNo: x.has_serial_no,
    incomeAccount: x.income_account,
    expenseAccount: x.expense_account, disabled: x.disabled }));
}
export async function getItem(
  client: PoolClient, tenantId: string, itemCode: string,
): Promise<ItemRecord | null> {
  return (await listItems(client, tenantId)).find((i) => i.itemCode === itemCode) ?? null;
}

export async function createPriceList(client: PoolClient, tenantId: string, input: {
  name: string; currency?: string; buying?: boolean; selling?: boolean;
}): Promise<{ id: string; name: string }> {
  const r = await client.query<{ id: string }>(
    `INSERT INTO price_list (tenant_id, name, currency, buying, selling) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (tenant_id, name) DO UPDATE SET currency=EXCLUDED.currency,
       buying=EXCLUDED.buying, selling=EXCLUDED.selling RETURNING id`,
    [tenantId, input.name, input.currency ?? "VND", input.buying ?? false, input.selling ?? true]);
  return { id: r.rows[0]?.id ?? "", name: input.name };
}
export async function createItemPrice(client: PoolClient, tenantId: string, input: {
  itemCode: string; priceList: string; rate: string; uom?: string;
  validFrom?: string; validUpto?: string;
}): Promise<void> {
  await client.query(
    `INSERT INTO item_price (tenant_id, item_code, price_list, uom, rate, valid_from, valid_upto)
     VALUES ($1,$2,$3,$4,$5,COALESCE($6::date, CURRENT_DATE),$7::date)`,
    [tenantId, input.itemCode, input.priceList, input.uom ?? null, input.rate,
     input.validFrom ?? null, input.validUpto ?? null]);
}
/** Giá hiệu lực tại ngày: valid_from gần nhất ≤ ngày và chưa hết hạn. */
export async function getItemPrice(
  client: PoolClient, tenantId: string, itemCode: string, priceList: string, date: string,
): Promise<string | null> {
  const r = await client.query<{ rate: string }>(
    `SELECT rate::text FROM item_price
     WHERE tenant_id=$1 AND item_code=$2 AND price_list=$3
       AND valid_from <= $4::date AND (valid_upto IS NULL OR valid_upto >= $4::date)
     ORDER BY valid_from DESC, created_at DESC LIMIT 1`,
    [tenantId, itemCode, priceList, date]);
  return r.rows[0]?.rate ?? null;
}
