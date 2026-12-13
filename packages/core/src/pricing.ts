import { Decimal, dec, type MoneyInput } from "./money.js";

/** Pricing Rule deterministic (M4-T08): một rule thắng, explain mọi ứng viên. */
export interface PricingRule {
  name: string;
  priority: number;
  itemCode?: string;
  itemGroup?: string;
  customer?: string;
  priceList?: string;
  minQty?: MoneyInput;
  maxQty?: MoneyInput;
  validFrom?: string;
  validUpto?: string;
  /** Giá cố định thay giá gốc. */
  rate?: MoneyInput;
  discountPercent?: MoneyInput;
  discountAmount?: MoneyInput;
}
export interface PricingContext {
  itemCode: string;
  itemGroup?: string;
  customer?: string;
  priceList?: string;
  qty: MoneyInput;
  date: string;
  baseRate: MoneyInput;
}
export interface PricingExplanation {
  rule: string; matched: boolean; reason: string;
}
export interface PricingResult {
  rate: string; discountPercent: string; appliedRule: string | null;
  explanation: PricingExplanation[];
}

function specificity(rule: PricingRule): number {
  return [rule.itemCode, rule.customer, rule.itemGroup, rule.priceList,
    rule.minQty, rule.maxQty].filter((v) => v !== undefined).length;
}
function mismatch(rule: PricingRule, ctx: PricingContext): string | null {
  if (rule.itemCode && rule.itemCode !== ctx.itemCode) return `mã hàng ${rule.itemCode} ≠ ${ctx.itemCode}`;
  if (rule.itemGroup && rule.itemGroup !== ctx.itemGroup) return `nhóm hàng ${rule.itemGroup} không khớp`;
  if (rule.customer && rule.customer !== ctx.customer) return `khách hàng ${rule.customer} không khớp`;
  if (rule.priceList && rule.priceList !== ctx.priceList) return `bảng giá ${rule.priceList} không khớp`;
  const qty = dec(ctx.qty);
  if (rule.minQty !== undefined && qty.lt(dec(rule.minQty))) {
    return `số lượng ${qty.toString()} < tối thiểu ${dec(rule.minQty).toString()}`;
  }
  if (rule.maxQty !== undefined && qty.gt(dec(rule.maxQty))) {
    return `số lượng ${qty.toString()} > tối đa ${dec(rule.maxQty).toString()}`;
  }
  if (rule.validFrom && ctx.date < rule.validFrom) return `chưa hiệu lực (từ ${rule.validFrom})`;
  if (rule.validUpto && ctx.date > rule.validUpto) return `đã hết hiệu lực (${rule.validUpto})`;
  return null;
}

export function evaluatePricing(rules: PricingRule[], ctx: PricingContext): PricingResult {
  const evaluated = rules.map((rule) => ({ rule, miss: mismatch(rule, ctx) }));
  const matched = evaluated.filter((e) => e.miss === null).map((e) => e.rule)
    .sort((a, b) =>
      a.priority - b.priority
      || specificity(b) - specificity(a)
      || a.name.localeCompare(b.name));
  const winner = matched[0] ?? null;
  const base = dec(ctx.baseRate);
  let rate = base;
  let discountPercent = new Decimal(0);
  if (winner) {
    if (winner.rate !== undefined) {
      rate = dec(winner.rate);
      discountPercent = base.isZero() ? new Decimal(0)
        : base.minus(rate).div(base).times(100);
    } else if (winner.discountPercent !== undefined) {
      discountPercent = dec(winner.discountPercent);
      rate = base.times(new Decimal(1).minus(discountPercent.div(100)));
    } else if (winner.discountAmount !== undefined) {
      rate = base.minus(dec(winner.discountAmount));
      discountPercent = base.isZero() ? new Decimal(0)
        : dec(winner.discountAmount).div(base).times(100);
    }
  }
  const explanation: PricingExplanation[] = [...evaluated]
    .sort((a, b) => a.rule.name.localeCompare(b.rule.name))
    .map(({ rule, miss }) => {
      if (miss) return { rule: rule.name, matched: false, reason: `Không áp dụng: ${miss}` };
      if (winner && rule.name === winner.name) {
        return { rule: rule.name, matched: true,
          reason: `Áp dụng: priority ${rule.priority}, độ cụ thể ${specificity(rule)} — thắng theo thứ tự deterministic` };
      }
      return { rule: rule.name, matched: true,
        reason: `Khớp nhưng thua "${winner?.name}" (priority ${rule.priority} vs ${winner?.priority}, độ cụ thể ${specificity(rule)} vs ${winner ? specificity(winner) : 0})` };
    });
  return {
    rate: rate.toDecimalPlaces(4).toString(),
    discountPercent: discountPercent.toDecimalPlaces(4).toString(),
    appliedRule: winner?.name ?? null,
    explanation,
  };
}
