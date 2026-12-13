import { Decimal, dec, type MoneyInput } from "./money.js";

/**
 * Định dạng vi-VN nhất quán M10-T06: nhóm nghìn '.', thập phân ',',
 * ngày dd/MM/yyyy. Tiền/số lượng nhận chuỗi Decimal (P3), không qua float
 * nên số lớn giữ đúng từng chữ số.
 */
function groupThousands(intPart: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

export function formatNumberVN(value: MoneyInput, fractionDigits = 0): string {
  const rounded = dec(value).toDecimalPlaces(fractionDigits, Decimal.ROUND_HALF_UP);
  const sign = rounded.isNegative() ? "-" : "";
  const [intPart = "0", fracPart = ""] = rounded.abs().toFixed(fractionDigits).split(".");
  return sign + groupThousands(intPart)
    + (fractionDigits > 0 ? `,${fracPart.padEnd(fractionDigits, "0")}` : "");
}

/** VND không có đơn vị lẻ (0 chữ số); ngoại tệ mặc định 2 chữ số lẻ. */
export function formatMoneyVN(value: MoneyInput, currency = "VND"): string {
  const code = currency.toUpperCase();
  const digits = code === "VND" ? 0 : 2;
  const suffix = code === "VND" ? "₫" : code;
  return `${formatNumberVN(value, digits)} ${suffix}`;
}

function toDate(value: string | Date): Date {
  // Chuỗi yyyy-mm-dd hiểu là ngày lịch địa phương, tránh lệch múi giờ UTC.
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [y = 1970, m = 1, d = 1] = value.split("-").map(Number);
    return new Date(y, m - 1, d);
  }
  return value instanceof Date ? value : new Date(value);
}

const pad = (n: number) => String(n).padStart(2, "0");

export function formatDateVN(value: string | Date): string {
  const d = toDate(value);
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

export function formatDateTimeVN(value: string | Date): string {
  const d = toDate(value);
  return `${formatDateVN(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
