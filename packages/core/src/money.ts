import { Decimal } from "decimal.js";

// Tiền/số lượng dùng Decimal (P3); API truyền chuỗi decimal.
Decimal.set({ rounding: Decimal.ROUND_HALF_UP });
export { Decimal };
export type MoneyInput = string | Decimal;
export function dec(value: MoneyInput): Decimal {
  return value instanceof Decimal ? value : new Decimal(value);
}
export function moneyString(value: MoneyInput): string {
  return dec(value).toString();
}
