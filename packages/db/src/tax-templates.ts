import {
  calculateTaxes, KernelError,
  type ChargeType, type TaxItemInput, type TaxResult, type TaxRowInput,
} from "@hass/core";
import type { PoolClient } from "pg";

export interface TaxTemplateRowInput extends TaxRowInput { idx?: number }
export interface TaxTemplateRecord {
  id: string; name: string; kind: string; companyId: string | null;
  isDefault: boolean; rows: TaxRowInput[];
}

interface RowDb {
  idx: number; charge_type: ChargeType; rate: string; amount: string;
  row_id: number | null; account_head: string | null; description: string | null;
  included_in_print_rate: boolean; add_deduct: "Add" | "Deduct";
}
function toTaxRow(r: RowDb): TaxRowInput {
  return {
    chargeType: r.charge_type, rate: r.rate, amount: r.amount,
    ...(r.row_id ? { rowId: r.row_id } : {}),
    ...(r.account_head ? { accountHead: r.account_head } : {}),
    ...(r.description ? { description: r.description } : {}),
    includedInPrintRate: r.included_in_print_rate, addDeduct: r.add_deduct,
  };
}

export async function createTaxTemplate(client: PoolClient, tenantId: string, input: {
  name: string; kind?: string; companyId?: string; isDefault?: boolean;
  rows: TaxTemplateRowInput[];
}): Promise<TaxTemplateRecord> {
  const r = await client.query<{ id: string }>(
    `INSERT INTO tax_template (tenant_id, name, kind, company_id, is_default)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (tenant_id, name) DO UPDATE SET kind=EXCLUDED.kind,
       company_id=EXCLUDED.company_id, is_default=EXCLUDED.is_default
     RETURNING id`,
    [tenantId, input.name, input.kind ?? "SELLING", input.companyId ?? null, input.isDefault ?? false]);
  const id = r.rows[0]?.id ?? "";
  await client.query("DELETE FROM tax_template_row WHERE tenant_id=$1 AND template_id=$2", [tenantId, id]);
  for (const [i, row] of input.rows.entries()) {
    await client.query(
      `INSERT INTO tax_template_row (tenant_id, template_id, idx, charge_type, rate, amount,
         row_id, account_head, description, included_in_print_rate, add_deduct)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [tenantId, id, row.idx ?? i + 1, row.chargeType, String(row.rate ?? "0"),
       String(row.amount ?? "0"), row.rowId ?? null, row.accountHead ?? null,
       row.description ?? null, row.includedInPrintRate ?? false, row.addDeduct ?? "Add"]);
  }
  return getTaxTemplate(client, tenantId, id);
}

export async function getTaxTemplate(
  client: PoolClient, tenantId: string, idOrName: string,
): Promise<TaxTemplateRecord> {
  const r = await client.query<{
    id: string; name: string; kind: string; company_id: string | null; is_default: boolean;
  }>("SELECT * FROM tax_template WHERE tenant_id=$1 AND (id::text=$2 OR name=$2) LIMIT 1",
    [tenantId, idOrName]);
  const tpl = r.rows[0];
  if (!tpl) throw new KernelError("NOT_FOUND", `Không tìm thấy mẫu thuế: ${idOrName}`);
  const rows = await client.query<RowDb>(
    "SELECT * FROM tax_template_row WHERE tenant_id=$1 AND template_id=$2 ORDER BY idx",
    [tenantId, tpl.id]);
  return { id: tpl.id, name: tpl.name, kind: tpl.kind, companyId: tpl.company_id,
    isDefault: tpl.is_default, rows: rows.rows.map(toTaxRow) };
}

export async function listTaxTemplates(
  client: PoolClient, tenantId: string, kind?: string,
): Promise<TaxTemplateRecord[]> {
  const r = await client.query<{ id: string }>(
    "SELECT id FROM tax_template WHERE tenant_id=$1 AND ($2::text IS NULL OR kind=$2) ORDER BY name",
    [tenantId, kind ?? null]);
  const out: TaxTemplateRecord[] = [];
  for (const row of r.rows) out.push(await getTaxTemplate(client, tenantId, row.id));
  return out;
}

/** Chọn template → tự điền dòng thuế và tính totals ở server (P1). */
export async function applyTaxTemplate(
  client: PoolClient, tenantId: string, templateIdOrName: string,
  items: TaxItemInput[], precision = 2,
): Promise<{ template: TaxTemplateRecord; taxRows: TaxRowInput[]; calculation: TaxResult }> {
  const template = await getTaxTemplate(client, tenantId, templateIdOrName);
  return { template, taxRows: template.rows,
    calculation: calculateTaxes({ items, taxes: template.rows, precision }) };
}

export interface ItemTaxRecord { id: string; itemCode: string; accountHead: string; rate: string }
export async function createItemTax(client: PoolClient, tenantId: string, input: {
  itemCode: string; accountHead: string; rate: string;
}): Promise<ItemTaxRecord> {
  const r = await client.query<{ id: string; rate: string }>(
    `INSERT INTO item_tax (tenant_id, item_code, account_head, rate) VALUES ($1,$2,$3,$4)
     ON CONFLICT (tenant_id, item_code, account_head) DO UPDATE SET rate=EXCLUDED.rate
     RETURNING id, rate::text`,
    [tenantId, input.itemCode, input.accountHead, input.rate]);
  return { id: r.rows[0]?.id ?? "", itemCode: input.itemCode,
    accountHead: input.accountHead, rate: r.rows[0]?.rate ?? input.rate };
}
export async function listItemTaxes(
  client: PoolClient, tenantId: string, itemCode: string,
): Promise<ItemTaxRecord[]> {
  const r = await client.query<{ id: string; item_code: string; account_head: string; rate: string }>(
    "SELECT id, item_code, account_head, rate::text FROM item_tax WHERE tenant_id=$1 AND item_code=$2 ORDER BY account_head",
    [tenantId, itemCode]);
  return r.rows.map((x) => ({ id: x.id, itemCode: x.item_code, accountHead: x.account_head, rate: x.rate }));
}

export interface WithholdingRecord {
  id: string; name: string; rate: string; accountHead: string | null; threshold: string;
}
export async function createWithholdingCategory(client: PoolClient, tenantId: string, input: {
  name: string; rate: string; accountHead?: string; threshold?: string;
}): Promise<WithholdingRecord> {
  const r = await client.query<{ id: string; rate: string; threshold: string }>(
    `INSERT INTO withholding_category (tenant_id, name, rate, account_head, threshold)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (tenant_id, name) DO UPDATE SET rate=EXCLUDED.rate,
       account_head=EXCLUDED.account_head, threshold=EXCLUDED.threshold
     RETURNING id, rate::text, threshold::text`,
    [tenantId, input.name, input.rate, input.accountHead ?? null, input.threshold ?? "0"]);
  return { id: r.rows[0]?.id ?? "", name: input.name, rate: r.rows[0]?.rate ?? input.rate,
    accountHead: input.accountHead ?? null, threshold: r.rows[0]?.threshold ?? "0" };
}
export async function listWithholdingCategories(
  client: PoolClient, tenantId: string,
): Promise<WithholdingRecord[]> {
  const r = await client.query<{
    id: string; name: string; rate: string; account_head: string | null; threshold: string;
  }>("SELECT id, name, rate::text, account_head, threshold::text FROM withholding_category WHERE tenant_id=$1 ORDER BY name",
    [tenantId]);
  return r.rows.map((x) => ({ id: x.id, name: x.name, rate: x.rate,
    accountHead: x.account_head, threshold: x.threshold }));
}
