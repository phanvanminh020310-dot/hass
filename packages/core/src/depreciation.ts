import { KernelError } from "./errors.js";
import { Decimal, dec, type MoneyInput } from "./money.js";

/** Khấu hao tài sản thuần (§4.9): Decimal, ROUND_HALF_UP theo precision,
 * dòng cuối nhận phần còn lại để Σ lịch = cost - salvage tuyệt đối. */
export type DepreciationMethod = "STRAIGHT_LINE" | "DECLINING_BALANCE";
export interface DepreciationInput {
  cost: MoneyInput; salvage: MoneyInput; usefulLifeMonths: number;
  startDate: string; method: DepreciationMethod;
  ratePercent?: MoneyInput; periodMonths?: number; precision?: number;
  openingAccumulated?: MoneyInput;
}
export interface DepreciationRow {
  index: number; date: string; amount: string;
  accumulatedAfter: string; netBookValueAfter: string;
}

function addMonthsEndOfMonth(iso: string, months: number): string {
  const [y, m] = iso.split("-").map(Number);
  const total = (y as number) * 12 + ((m as number) - 1) + months;
  const year = Math.floor(total / 12);
  const month = total % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const mm = String(month + 1).padStart(2, "0");
  return `${year}-${mm}-${String(lastDay).padStart(2, "0")}`;
}

export function buildDepreciationSchedule(
  input: DepreciationInput,
): DepreciationRow[] {
  const precision = input.precision ?? 2;
  const periodMonths = input.periodMonths ?? 1;
  const cost = dec(input.cost);
  const salvage = dec(input.salvage);
  const opening = dec(input.openingAccumulated ?? "0");
  if (cost.lte(0) || salvage.lt(0) || salvage.gt(cost)
    || input.usefulLifeMonths <= 0 || periodMonths <= 0
    || opening.lt(0) || opening.gt(cost.minus(salvage))) {
    throw new KernelError("VALIDATION", "Thông số khấu hao không hợp lệ");
  }
  const periods = Math.ceil(input.usefulLifeMonths / periodMonths);
  const depreciable = cost.minus(salvage).minus(opening);
  const rows: DepreciationRow[] = [];
  let accumulated = opening;
  let nbv = cost.minus(opening);
  for (let i = 1; i <= periods; i += 1) {
    let amount: Decimal;
    if (i === periods) {
      amount = nbv.minus(salvage);
    } else if (input.method === "STRAIGHT_LINE") {
      amount = depreciable.div(periods)
        .toDecimalPlaces(precision, Decimal.ROUND_HALF_UP);
    } else {
      const rate = dec(input.ratePercent ?? "0").div(100);
      if (rate.lte(0)) {
        throw new KernelError("VALIDATION",
          "Khấu hao số dư giảm dần cần tỷ lệ %/kỳ > 0");
      }
      amount = nbv.times(rate)
        .toDecimalPlaces(precision, Decimal.ROUND_HALF_UP);
    }
    if (amount.gt(nbv.minus(salvage))) amount = nbv.minus(salvage);
    if (amount.lt(0)) amount = new Decimal(0);
    accumulated = accumulated.plus(amount);
    nbv = nbv.minus(amount);
    rows.push({
      index: i,
      date: addMonthsEndOfMonth(input.startDate, (i - 1) * periodMonths),
      amount: amount.toFixed(precision),
      accumulatedAfter: accumulated.toFixed(precision),
      netBookValueAfter: nbv.toFixed(precision),
    });
  }
  return rows;
}

/** Khấu hao prorata theo ngày trong tháng của fromDate đến toDate (gồm 2 đầu). */
export function prorataDepreciation(input: {
  monthlyAmount: MoneyInput; fromDate: string; toDate: string;
  precision?: number;
}): string {
  const precision = input.precision ?? 2;
  const from = new Date(`${input.fromDate}T00:00:00Z`);
  const to = new Date(`${input.toDate}T00:00:00Z`);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to < from) {
    throw new KernelError("VALIDATION", "Khoảng ngày prorata không hợp lệ");
  }
  const daysInMonth = new Date(Date.UTC(
    from.getUTCFullYear(), from.getUTCMonth() + 1, 0)).getUTCDate();
  const days = Math.floor((to.getTime() - from.getTime()) / 86_400_000) + 1;
  const capped = Math.min(days, daysInMonth);
  return dec(input.monthlyAmount).times(capped).div(daysInMonth)
    .toDecimalPlaces(precision, Decimal.ROUND_HALF_UP).toFixed(precision);
}
