import { Decimal, dec, type MoneyInput } from "./money.js";

/** Tax engine thuần §4.6 — Decimal, ROUND_HALF_UP tại từng dòng tiền. */
export type ChargeType =
  | "ON_NET_TOTAL" | "ON_PREVIOUS_ROW_AMOUNT" | "ON_PREVIOUS_ROW_TOTAL" | "ACTUAL";

export interface TaxItemInput {
  qty: MoneyInput;
  rate: MoneyInput;
  discountPercent?: MoneyInput;
  discountAmount?: MoneyInput;
}
export interface TaxRowInput {
  chargeType: ChargeType;
  rate?: MoneyInput;
  /** ACTUAL: số tiền nhập trực tiếp. */
  amount?: MoneyInput;
  /** Tham chiếu dòng thuế trước, 1-based theo thứ tự idx. */
  rowId?: number;
  includedInPrintRate?: boolean;
  addDeduct?: "Add" | "Deduct";
  accountHead?: string;
  description?: string;
}
export interface TaxInput {
  items: TaxItemInput[];
  taxes: TaxRowInput[];
  precision?: number;
  /** Chiết khấu tổng (số tiền) phân bổ theo tỷ lệ dòng hàng. */
  discountAmount?: MoneyInput;
  discountPercent?: MoneyInput;
  /** Precision làm tròn tổng cuối (tiền tệ); mặc định = precision. */
  totalPrecision?: number;
}
export interface TaxItemResult {
  qty: string; rate: string; amount: string; netAmount: string;
  taxAllocations: string[];
}
export interface TaxRowResult {
  chargeType: ChargeType; rate: string; amount: string;
  cumulativeTotal: string; allocations: string[];
  accountHead?: string; description?: string; addDeduct: "Add" | "Deduct";
  includedInPrintRate: boolean;
}
export interface TaxResult {
  items: TaxItemResult[]; taxes: TaxRowResult[];
  netTotal: string; totalTaxes: string; grandTotal: string;
  roundedTotal: string; roundingAdjustment: string;
}

const ZERO = new Decimal(0);

function allocate(total: Decimal, weights: Decimal[], p: number): Decimal[] {
  if (weights.length === 0) return [];
  const weightSum = weights.reduce((a, w) => a.plus(w), ZERO);
  const out: Decimal[] = [];
  let assigned = ZERO;
  for (let i = 0; i < weights.length; i++) {
    if (i === weights.length - 1) {
      out.push(total.minus(assigned));
    } else {
      const share = weightSum.isZero()
        ? ZERO
        : total.times(weights[i] ?? ZERO).div(weightSum).toDecimalPlaces(p);
      out.push(share);
      assigned = assigned.plus(share);
    }
  }
  return out;
}

export function calculateTaxes(input: TaxInput): TaxResult {
  const p = input.precision ?? 2;
  const round = (v: Decimal) => v.toDecimalPlaces(p);

  // 1. Thành tiền dòng (sau chiết khấu dòng)
  const grossAmounts = input.items.map((item) => {
    let amount = dec(item.qty).times(dec(item.rate));
    if (item.discountPercent !== undefined) {
      amount = amount.times(new Decimal(1).minus(dec(item.discountPercent).div(100)));
    }
    if (item.discountAmount !== undefined) amount = amount.minus(dec(item.discountAmount));
    return round(amount);
  });
  const grossTotal = grossAmounts.reduce((a, x) => a.plus(x), ZERO);

  // 2. Chiết khấu tổng phân bổ theo tỷ lệ, dòng cuối nhận dư
  let discountTotal = ZERO;
  if (input.discountAmount !== undefined) discountTotal = round(dec(input.discountAmount));
  else if (input.discountPercent !== undefined) {
    discountTotal = round(grossTotal.times(dec(input.discountPercent)).div(100));
  }
  const discountShares = allocate(discountTotal, grossAmounts, p);
  const afterDiscount = grossAmounts.map((a, i) => a.minus(discountShares[i] ?? ZERO));
  const afterDiscountTotal = afterDiscount.reduce((a, x) => a.plus(x), ZERO);

  // 3. Inclusive: giá đã gồm thuế → tách net. Một cấp ON_NET_TOTAL theo §4.6;
  //    nhiều cấp giải lần lượt từ dòng cuối về đầu bằng hệ số tích lũy.
  const inclusiveRows = input.taxes.filter((t) => t.includedInPrintRate);
  let netAmounts = afterDiscount;
  let netTotal = afterDiscountTotal;
  if (inclusiveRows.length > 0 && afterDiscountTotal.gt(0)) {
    let factor = new Decimal(1);
    for (let i = input.taxes.length - 1; i >= 0; i--) {
      const row = input.taxes[i];
      if (!row?.includedInPrintRate) continue;
      if (row.chargeType === "ON_NET_TOTAL" || row.chargeType === "ON_PREVIOUS_ROW_TOTAL") {
        factor = factor.times(new Decimal(1).plus(dec(row.rate ?? "0").div(100)));
      } else if (row.chargeType === "ON_PREVIOUS_ROW_AMOUNT") {
        factor = factor.plus(dec(row.rate ?? "0").div(100));
      }
    }
    netTotal = round(afterDiscountTotal.div(factor));
    netAmounts = allocate(netTotal, afterDiscount, p);
  }

  // 4. Duyệt dòng thuế theo thứ tự
  const taxResults: TaxRowResult[] = [];
  let cumulative = netTotal;
  let totalTaxes = ZERO;
  input.taxes.forEach((row, idx) => {
    const rate = dec(row.rate ?? "0");
    let amount: Decimal;
    switch (row.chargeType) {
      case "ON_NET_TOTAL":
        amount = round(netTotal.times(rate).div(100));
        break;
      case "ON_PREVIOUS_ROW_AMOUNT": {
        const ref = taxResults[(row.rowId ?? idx) - 1];
        amount = round(dec(ref?.amount ?? "0").abs().times(rate).div(100));
        break;
      }
      case "ON_PREVIOUS_ROW_TOTAL": {
        const ref = taxResults[(row.rowId ?? idx) - 1];
        amount = round(dec(ref?.cumulativeTotal ?? netTotal.toString()).times(rate).div(100));
        break;
      }
      case "ACTUAL":
        amount = round(dec(row.amount ?? "0"));
        break;
    }
    const addDeduct = row.addDeduct ?? "Add";
    if (addDeduct === "Deduct") amount = amount.negated();
    cumulative = cumulative.plus(amount);
    totalTaxes = totalTaxes.plus(amount);
    taxResults.push({
      chargeType: row.chargeType, rate: rate.toString(), amount: amount.toString(),
      cumulativeTotal: cumulative.toString(),
      allocations: allocate(amount, netAmounts, p).map((x) => x.toString()),
      ...(row.accountHead ? { accountHead: row.accountHead } : {}),
      ...(row.description ? { description: row.description } : {}),
      addDeduct, includedInPrintRate: row.includedInPrintRate ?? false,
    });
  });

  // 5. Inclusive: điều chỉnh dòng inclusive cuối để net + thuế inclusive = gross
  if (inclusiveRows.length > 0) {
    const inclusiveSum = taxResults
      .filter((t) => t.includedInPrintRate)
      .reduce((a, t) => a.plus(t.amount), ZERO);
    const diff = afterDiscountTotal.minus(netTotal.plus(inclusiveSum));
    if (!diff.isZero()) {
      const lastIdx = taxResults.map((t, i) => (t.includedInPrintRate ? i : -1))
        .filter((i) => i >= 0).pop();
      if (lastIdx !== undefined) {
        const row = taxResults[lastIdx];
        if (row) {
          const newAmount = dec(row.amount).plus(diff);
          row.amount = newAmount.toString();
          row.allocations = allocate(newAmount, netAmounts, p).map((x) => x.toString());
          totalTaxes = totalTaxes.plus(diff);
          cumulative = cumulative.plus(diff);
          row.cumulativeTotal = dec(row.cumulativeTotal).plus(diff).toString();
        }
      }
    }
  }

  const grandTotal = netTotal.plus(totalTaxes);
  const roundedTotal = grandTotal.toDecimalPlaces(input.totalPrecision ?? p);
  return {
    items: input.items.map((item, i) => ({
      qty: dec(item.qty).toString(), rate: dec(item.rate).toString(),
      amount: (grossAmounts[i] ?? ZERO).toString(),
      netAmount: (netAmounts[i] ?? ZERO).toString(),
      taxAllocations: taxResults.map((t) => t.allocations[i] ?? "0"),
    })),
    taxes: taxResults,
    netTotal: netTotal.toString(), totalTaxes: totalTaxes.toString(),
    grandTotal: grandTotal.toString(), roundedTotal: roundedTotal.toString(),
    roundingAdjustment: roundedTotal.minus(grandTotal).toString(),
  };
}
