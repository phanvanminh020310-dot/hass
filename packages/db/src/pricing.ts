import {
  evaluatePricing, type PricingContext, type PricingResult, type PricingRule,
} from "@hass/core";
import type { PoolClient } from "pg";

interface Row {
  name: string; priority: number; item_code: string | null; item_group: string | null;
  customer: string | null; price_list: string | null;
  min_qty: string | null; max_qty: string | null;
  valid_from: string | null; valid_upto: string | null;
  rate: string | null; discount_percent: string | null; discount_amount: string | null;
}
function toRule(r: Row): PricingRule {
  return {
    name: r.name, priority: r.priority,
    ...(r.item_code ? { itemCode: r.item_code } : {}),
    ...(r.item_group ? { itemGroup: r.item_group } : {}),
    ...(r.customer ? { customer: r.customer } : {}),
    ...(r.price_list ? { priceList: r.price_list } : {}),
    ...(r.min_qty ? { minQty: r.min_qty } : {}),
    ...(r.max_qty ? { maxQty: r.max_qty } : {}),
    ...(r.valid_from ? { validFrom: String(r.valid_from).slice(0, 10) } : {}),
    ...(r.valid_upto ? { validUpto: String(r.valid_upto).slice(0, 10) } : {}),
    ...(r.rate ? { rate: r.rate } : {}),
    ...(r.discount_percent ? { discountPercent: r.discount_percent } : {}),
    ...(r.discount_amount ? { discountAmount: r.discount_amount } : {}),
  };
}
const COLS = `name, priority, item_code, item_group, customer, price_list,
  min_qty::text, max_qty::text, valid_from, valid_upto,
  rate::text, discount_percent::text, discount_amount::text`;

export async function createPricingRule(
  client: PoolClient, tenantId: string, rule: PricingRule,
): Promise<PricingRule> {
  await client.query(
    `INSERT INTO pricing_rule (tenant_id, name, priority, item_code, item_group, customer,
       price_list, min_qty, max_qty, valid_from, valid_upto, rate, discount_percent, discount_amount)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$11::date,$12,$13,$14)
     ON CONFLICT (tenant_id, name) DO UPDATE SET priority=EXCLUDED.priority,
       item_code=EXCLUDED.item_code, item_group=EXCLUDED.item_group, customer=EXCLUDED.customer,
       price_list=EXCLUDED.price_list, min_qty=EXCLUDED.min_qty, max_qty=EXCLUDED.max_qty,
       valid_from=EXCLUDED.valid_from, valid_upto=EXCLUDED.valid_upto, rate=EXCLUDED.rate,
       discount_percent=EXCLUDED.discount_percent, discount_amount=EXCLUDED.discount_amount`,
    [tenantId, rule.name, rule.priority, rule.itemCode ?? null, rule.itemGroup ?? null,
     rule.customer ?? null, rule.priceList ?? null,
     rule.minQty !== undefined ? String(rule.minQty) : null,
     rule.maxQty !== undefined ? String(rule.maxQty) : null,
     rule.validFrom ?? null, rule.validUpto ?? null,
     rule.rate !== undefined ? String(rule.rate) : null,
     rule.discountPercent !== undefined ? String(rule.discountPercent) : null,
     rule.discountAmount !== undefined ? String(rule.discountAmount) : null]);
  return rule;
}
export async function listPricingRules(
  client: PoolClient, tenantId: string,
): Promise<PricingRule[]> {
  const r = await client.query<Row>(
    `SELECT ${COLS} FROM pricing_rule WHERE tenant_id=$1 AND NOT disabled ORDER BY priority, name`,
    [tenantId]);
  return r.rows.map(toRule);
}
/** Đánh giá giá ở server kèm explain (P1). */
export async function evaluatePricingForTenant(
  client: PoolClient, tenantId: string, ctx: PricingContext,
): Promise<PricingResult> {
  return evaluatePricing(await listPricingRules(client, tenantId), ctx);
}
