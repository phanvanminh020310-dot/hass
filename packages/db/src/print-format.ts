import type { DocTypeDef } from "@hass/meta";
import type { PoolClient } from "pg";

/** Print format M9-T03: dữ liệu in + letterhead theo company, HTML template
 * theo DocType; số tiền lấy nguyên từ chứng từ server đã tính (P1). */
export interface PrintData {
  doctype: string;
  name: string;
  docstatus: number;
  data: Record<string, unknown>;
  children: Record<string, Record<string, unknown>[]>;
  letterhead: { companyName: string; companyAbbr: string };
}

export async function getPrintData(
  client: PoolClient, tenantId: string, doctype: string, name: string,
): Promise<PrintData | null> {
  const doc = await client.query<{
    id: string; name: string; docstatus: number; data: Record<string, unknown>;
  }>(
    "SELECT id, name, docstatus, data FROM document WHERE tenant_id=$1 AND doctype=$2 AND name=$3",
    [tenantId, doctype, name]);
  const row = doc.rows[0];
  if (!row) return null;
  const child = await client.query<{ fieldname: string; data: Record<string, unknown> }>(
    `SELECT fieldname, data FROM document_child
     WHERE tenant_id=$1 AND parent_id=$2 ORDER BY fieldname, idx`,
    [tenantId, row.id]);
  const children: Record<string, Record<string, unknown>[]> = {};
  for (const c of child.rows) {
    (children[c.fieldname] ??= []).push(c.data);
  }
  const companyRef = typeof row.data["company"] === "string" ? row.data["company"] : "";
  const company = await client.query<{ name: string; abbr: string }>(
    `SELECT name, abbr FROM company WHERE tenant_id=$1 AND (name=$2 OR abbr=$2)
     ORDER BY name LIMIT 1`,
    [tenantId, companyRef]);
  const fallback = company.rows[0] ?? (await client.query<{ name: string; abbr: string }>(
    "SELECT name, abbr FROM company WHERE tenant_id=$1 ORDER BY name LIMIT 1", [tenantId])).rows[0];
  return {
    doctype, name: row.name, docstatus: row.docstatus, data: row.data, children,
    letterhead: {
      companyName: fallback?.name ?? companyRef,
      companyAbbr: fallback?.abbr ?? "",
    },
  };
}

const esc = (value: unknown): string =>
  String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** Định dạng hiển thị từ chuỗi decimal server; không tính lại tiền (P1). */
const money = (value: unknown): string => {
  const n = Number(value);
  return Number.isFinite(n) && value !== "" && value != null
    ? new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 2 }).format(n)
    : esc(value);
};
const statusLabel = (docstatus: number) =>
  docstatus === 1 ? "Đã ghi sổ" : docstatus === 2 ? "Đã hủy" : "Nháp";

const TITLES: Record<string, string> = {
  "Sales Invoice": "HÓA ĐƠN BÁN HÀNG",
  "Purchase Invoice": "HÓA ĐƠN MUA HÀNG",
  "Sales Order": "ĐƠN BÁN HÀNG",
  "Purchase Order": "ĐƠN MUA HÀNG",
  "Delivery Note": "PHIẾU XUẤT GIAO HÀNG",
  "Purchase Receipt": "PHIẾU NHẬP MUA HÀNG",
  "Payment Entry": "PHIẾU THU / CHI",
  "Journal Entry": "BÚT TOÁN KẾ TOÁN",
};

function invoiceBody(print: PrintData): string {
  const d = print.data;
  const party = d["customer"] ?? d["supplier"] ?? "";
  const partyLabel = d["customer"] !== undefined ? "Khách hàng" : "Nhà cung cấp";
  const items = (print.children["items"] ?? []).map((item, i) => `<tr>
      <td>${i + 1}</td><td>${esc(item["item_code"] ?? "")}</td>
      <td>${esc(item["description"] ?? item["item_name"] ?? "")}</td>
      <td class="num">${esc(item["qty"] ?? "")}</td>
      <td class="num">${money(item["rate"])}</td>
      <td class="num">${money(item["amount"])}</td></tr>`).join("");
  const taxes = (print.children["taxes"] ?? []).map((tax) => `<tr>
      <td colspan="5">${esc(tax["description"] ?? "Thuế")}</td>
      <td class="num">${money(tax["tax_amount"])}</td></tr>`).join("");
  return `
  <p><strong>${partyLabel}:</strong> ${esc(party)} &nbsp;·&nbsp;
     <strong>Ngày:</strong> ${esc(d["posting_date"] ?? "")} &nbsp;·&nbsp;
     <strong>Tiền tệ:</strong> ${esc(d["currency"] ?? "VND")}</p>
  <table><thead><tr><th>#</th><th>Mã hàng</th><th>Diễn giải</th>
    <th class="num">Số lượng</th><th class="num">Đơn giá</th><th class="num">Thành tiền</th></tr></thead>
    <tbody>${items}
    <tr class="total"><td colspan="5">Tiền chưa thuế</td><td class="num">${money(d["net_total"])}</td></tr>
    ${taxes}
    <tr class="total"><td colspan="5">Tổng thanh toán</td><td class="num">${money(d["grand_total"])}</td></tr>
    <tr><td colspan="5">Còn phải thu/trả</td><td class="num">${money(d["outstanding_amount"])}</td></tr>
    </tbody></table>
  ${d["remarks"] ? `<p><strong>Diễn giải:</strong> ${esc(d["remarks"])}</p>` : ""}`;
}

function genericBody(def: DocTypeDef, print: PrintData): string {
  const fields = def.fields
    .filter((f) => f.fieldtype !== "Table" && !f.hidden)
    .map((f) => {
      const value = print.data[f.fieldname];
      const shown = f.fieldtype === "Currency" || f.fieldtype === "Decimal"
        ? money(value) : esc(value ?? "—");
      return `<tr><td class="label">${esc(f.label)}</td><td>${shown}</td></tr>`;
    }).join("");
  const childTables = Object.entries(print.children).map(([field, rows]) => {
    const label = def.fields.find((f) => f.fieldname === field)?.label ?? field;
    const lines = rows.map((row) => `<tr><td>${esc(row["description"] ?? row["item_code"] ?? "")}</td>
      <td class="num">${money(row["amount"] ?? row["qty"] ?? "")}</td></tr>`).join("");
    return `<h2>${esc(label)}</h2><table><tbody>${lines}</tbody></table>`;
  }).join("");
  return `<table><tbody>${fields}</tbody></table>${childTables}`;
}

export function renderPrintHtml(def: DocTypeDef, print: PrintData): string {
  const title = TITLES[print.doctype] ?? print.doctype.toUpperCase();
  const body = print.doctype === "Sales Invoice" || print.doctype === "Purchase Invoice"
    ? invoiceBody(print) : genericBody(def, print);
  return `<!DOCTYPE html>
<html lang="vi"><head><meta charset="utf-8"><title>${esc(title)} ${esc(print.name)}</title>
<style>
  body { font-family: "DejaVu Sans", Arial, sans-serif; font-size: 13px; color: #1B1B1F; margin: 32px; }
  header { display: flex; justify-content: space-between; border-bottom: 2px solid #5E6AD2; padding-bottom: 12px; }
  .company { font-size: 18px; font-weight: 700; }
  .muted { color: #6B6F76; }
  h1 { font-size: 20px; text-align: center; letter-spacing: .02em; margin: 20px 0 4px; }
  .doc-name { text-align: center; font-family: monospace; margin-bottom: 16px; }
  table { width: 100%; border-collapse: collapse; margin: 12px 0; }
  th, td { border-bottom: 1px solid #ECECEE; padding: 6px 8px; text-align: left; }
  th { font-size: 11px; text-transform: uppercase; color: #6B6F76; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .total td { font-weight: 700; border-top: 1px solid #DCDCE0; }
  .label { color: #6B6F76; width: 40%; }
  footer { margin-top: 32px; display: flex; justify-content: space-between; color: #6B6F76; }
</style></head><body>
<header>
  <div><div class="company">${esc(print.letterhead.companyName)}</div>
  <div class="muted">${esc(print.letterhead.companyAbbr)}</div></div>
  <div class="muted">${esc(statusLabel(print.docstatus))}</div>
</header>
<h1>${esc(title)}</h1>
<div class="doc-name">${esc(print.name)}</div>
${body}
<footer><span>Người lập</span><span>Kế toán trưởng</span><span>Giám đốc</span></footer>
</body></html>`;
}
