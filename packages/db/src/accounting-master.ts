import { Decimal, KernelError } from "@hass/core";
import type { PoolClient } from "pg";

export interface CurrencyRecord { id: string; code: string; name: string; symbol: string; precision: number }
export interface FiscalYearRecord { id: string; companyId: string; name: string; startDate: string; endDate: string }

export async function createCurrency(client: PoolClient, tenantId: string,
  input: { code: string; name: string; symbol?: string; precision?: number }): Promise<CurrencyRecord> {
  const r = await client.query<{ id: string; code: string; name: string; symbol: string; precision: number }>(
    `INSERT INTO currency (tenant_id, code, name, symbol, precision) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (tenant_id, code) DO UPDATE SET name=EXCLUDED.name, symbol=EXCLUDED.symbol, precision=EXCLUDED.precision
     RETURNING id, code, name, symbol, precision`,
    [tenantId, input.code.toUpperCase(), input.name, input.symbol ?? "", input.precision ?? 2]);
  return r.rows[0] as CurrencyRecord;
}
export async function listCurrencies(client: PoolClient, tenantId: string): Promise<CurrencyRecord[]> {
  const r = await client.query<CurrencyRecord>(
    "SELECT id, code, name, symbol, precision FROM currency WHERE tenant_id=$1 ORDER BY code", [tenantId]);
  return r.rows;
}
export async function deleteCurrency(client: PoolClient, tenantId: string, code: string): Promise<void> {
  await client.query("DELETE FROM currency WHERE tenant_id=$1 AND code=$2", [tenantId, code.toUpperCase()]);
}
export async function createFiscalYear(client: PoolClient, tenantId: string,
  input: { companyId: string; name: string; startDate: string; endDate: string }): Promise<FiscalYearRecord> {
  try {
    const r = await client.query<{ id: string; company_id: string; name: string; start_date: string; end_date: string }>(
      `INSERT INTO fiscal_year (tenant_id, company_id, name, start_date, end_date) VALUES ($1,$2,$3,$4,$5)
       RETURNING id, company_id, name, start_date::text, end_date::text`,
      [tenantId, input.companyId, input.name, input.startDate, input.endDate]);
    const row = r.rows[0] as { id: string; company_id: string; name: string; start_date: string; end_date: string };
    return { id: row.id, companyId: row.company_id, name: row.name, startDate: row.start_date, endDate: row.end_date };
  } catch (err) {
    if (err instanceof Error && /exclusion|overlap/i.test(err.message)) {
      throw new KernelError("VALIDATION", "Năm tài chính chồng lấp với kỳ đã có", { startDate: "Chồng lấp kỳ" });
    }
    throw err;
  }
}
export async function listFiscalYears(client: PoolClient, tenantId: string, companyId?: string): Promise<FiscalYearRecord[]> {
  const r = await client.query<{ id: string; company_id: string; name: string; start_date: string; end_date: string }>(
    `SELECT id, company_id, name, start_date::text, end_date::text FROM fiscal_year
     WHERE tenant_id=$1 AND ($2::uuid IS NULL OR company_id=$2) ORDER BY start_date`,
    [tenantId, companyId ?? null]);
  return r.rows.map((row) => ({ id: row.id, companyId: row.company_id, name: row.name, startDate: row.start_date, endDate: row.end_date }));
}
export async function createExchangeRate(client: PoolClient, tenantId: string,
  input: { fromCurrency: string; toCurrency: string; date: string; rate: string }): Promise<void> {
  if (!new Decimal(input.rate).gt(0)) throw new KernelError("VALIDATION", "Tỷ giá phải lớn hơn 0", { rate: "Phải > 0" });
  await client.query(
    `INSERT INTO exchange_rate (tenant_id, from_currency, to_currency, rate_date, rate) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (tenant_id, from_currency, to_currency, rate_date) DO UPDATE SET rate=EXCLUDED.rate`,
    [tenantId, input.fromCurrency.toUpperCase(), input.toCurrency.toUpperCase(), input.date, input.rate]);
}
/** Tỷ giá gần nhất không muộn hơn ngày; tự nghịch đảo nếu chỉ có chiều ngược. Trả chuỗi decimal (P3). */
export async function getExchangeRate(client: PoolClient, tenantId: string,
  from: string, to: string, date: string): Promise<string> {
  const f = from.toUpperCase(); const t = to.toUpperCase();
  if (f === t) return "1";
  const direct = await client.query<{ rate: string }>(
    `SELECT rate::text FROM exchange_rate WHERE tenant_id=$1 AND from_currency=$2 AND to_currency=$3 AND rate_date<=$4
     ORDER BY rate_date DESC LIMIT 1`, [tenantId, f, t, date]);
  if (direct.rows[0]) return new Decimal(direct.rows[0].rate).toString();
  const inverse = await client.query<{ rate: string }>(
    `SELECT rate::text FROM exchange_rate WHERE tenant_id=$1 AND from_currency=$2 AND to_currency=$3 AND rate_date<=$4
     ORDER BY rate_date DESC LIMIT 1`, [tenantId, t, f, date]);
  if (inverse.rows[0]) return new Decimal(1).div(inverse.rows[0].rate).toString();
  throw new KernelError("VALIDATION", `Chưa có tỷ giá ${f}→${t} tại ${date}`, { exchangeRate: "Thiếu tỷ giá" });
}
export async function updateCompanyDefaults(client: PoolClient, tenantId: string, companyId: string,
  input: { defaultCurrency?: string }): Promise<void> {
  const r = await client.query(
    "UPDATE company SET default_currency=COALESCE($3, default_currency) WHERE tenant_id=$1 AND id=$2",
    [tenantId, companyId, input.defaultCurrency?.toUpperCase() ?? null]);
  if (r.rowCount === 0) throw new KernelError("NOT_FOUND", "Không tìm thấy công ty");
}
