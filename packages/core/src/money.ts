import { Decimal } from "decimal.js";

// Tiền/số lượng dùng Decimal (P3); API truyền chuỗi decimal.
// Precision 40: property valuation 1000 mẫu (M6-X1) bắt lỗi bảo toàn Σdiff
// ở precision mặc định 20 khi chia giá vốn bình quân nhiều bước.
Decimal.set({ rounding: Decimal.ROUND_HALF_UP, precision: 40 });
export { Decimal };
export type MoneyInput = string | Decimal;
export function dec(value: MoneyInput): Decimal {
  return value instanceof Decimal ? value : new Decimal(value);
}
export function moneyString(value: MoneyInput): string {
  return dec(value).toString();
}
