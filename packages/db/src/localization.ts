import { KernelError } from "@hass/core";
import type { PoolClient } from "pg";
import { applyChartTemplate, DEFAULT_CHART_TEMPLATE, type ChartTemplateNode } from "./accounts.js";
import { emitOutbox } from "./outbox.js";

/**
 * Localization VN M10-T06 [CẦN KẾ TOÁN XÁC NHẬN].
 * Mẫu COA TT133/TT99 ở đây là KHUNG CẤU HÌNH chọn được dựa trên COA mẫu hiện
 * có của hệ thống — KHÔNG khẳng định tuân thủ thông tư nào. Kế toán của doanh
 * nghiệp phải xác nhận/điều chỉnh danh mục tài khoản trước khi dùng thật.
 * Hóa đơn điện tử là hook tích hợp: mapping payload + hàng đợi outbox +
 * trạng thái phát hành; KHÔNG gọi nhà cung cấp thật, không bịa chuẩn pháp lý.
 */
export interface CoaTemplate {
  code: string;
  label: string;
  status: "awaiting_accountant_confirmation";
  note: string;
  accounts: ChartTemplateNode[];
}

const CONFIRM_NOTE =
  "Khung cấu hình chờ kế toán xác nhận: danh mục tài khoản dựa trên COA mẫu " +
  "hiện có, kế toán doanh nghiệp phải rà soát và điều chỉnh theo chế độ kế " +
  "toán áp dụng trước khi vận hành thật.";

export const COA_TEMPLATES: CoaTemplate[] = [
  { code: "TT133", label: "Mẫu COA cấu hình TT133 (chờ kế toán xác nhận)",
    status: "awaiting_accountant_confirmation", note: CONFIRM_NOTE,
    accounts: DEFAULT_CHART_TEMPLATE },
  { code: "TT99", label: "Mẫu COA cấu hình TT99 (chờ kế toán xác nhận)",
    status: "awaiting_accountant_confirmation", note: CONFIRM_NOTE,
    accounts: DEFAULT_CHART_TEMPLATE },
];

export interface LocalizationSetting {
  coaTemplateCode: string | null;
  locale: string;
  currency: string;
  dateFormat: string;
  einvoiceProvider: string | null;
  einvoiceConfig: Record<string, unknown>;
}

const DEFAULT_SETTING: LocalizationSetting = {
  coaTemplateCode: null, locale: "vi-VN", currency: "VND",
  dateFormat: "dd/MM/yyyy", einvoiceProvider: null, einvoiceConfig: {},
};

export async function getLocalizationSetting(
  client: PoolClient, tenantId: string,
): Promise<LocalizationSetting> {
  const r = await client.query<{
    coa_template_code: string | null; locale: string; currency: string;
    date_format: string; einvoice_provider: string | null;
    einvoice_config: Record<string, unknown>;
  }>("SELECT * FROM localization_setting WHERE tenant_id = $1", [tenantId]);
  const row = r.rows[0];
  if (!row) return { ...DEFAULT_SETTING };
  return {
    coaTemplateCode: row.coa_template_code, locale: row.locale,
    currency: row.currency, dateFormat: row.date_format,
    einvoiceProvider: row.einvoice_provider, einvoiceConfig: row.einvoice_config,
  };
}

export async function updateLocalizationSetting(
  client: PoolClient, tenantId: string,
  patch: Partial<LocalizationSetting>,
): Promise<LocalizationSetting> {
  const current = await getLocalizationSetting(client, tenantId);
  const next = { ...current, ...patch };
  await client.query(
    `INSERT INTO localization_setting
       (tenant_id, coa_template_code, locale, currency, date_format,
        einvoice_provider, einvoice_config, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now())
     ON CONFLICT (tenant_id) DO UPDATE SET
       coa_template_code = EXCLUDED.coa_template_code, locale = EXCLUDED.locale,
       currency = EXCLUDED.currency, date_format = EXCLUDED.date_format,
       einvoice_provider = EXCLUDED.einvoice_provider,
       einvoice_config = EXCLUDED.einvoice_config, updated_at = now()`,
    [tenantId, next.coaTemplateCode, next.locale, next.currency, next.dateFormat,
      next.einvoiceProvider, JSON.stringify(next.einvoiceConfig)]);
  return next;
}

/** Chọn mẫu COA cho company: áp danh mục tài khoản + lưu cấu hình, cùng transaction. */
export async function applyCoaTemplate(
  client: PoolClient, tenantId: string, companyId: string, code: string,
): Promise<{ created: number; template: CoaTemplate }> {
  const template = COA_TEMPLATES.find((t) => t.code === code);
  if (!template) {
    throw new KernelError("VALIDATION", `Mẫu COA không tồn tại: ${code}`,
      { code: "Chỉ chọn TT133 hoặc TT99 (khung cấu hình)" });
  }
  const { created } = await applyChartTemplate(client, tenantId, companyId, template.accounts);
  await updateLocalizationSetting(client, tenantId, { coaTemplateCode: code });
  return { created, template };
}

export interface EInvoiceIssue {
  id: string; salesInvoiceId: string; salesInvoiceName: string;
  provider: string; status: string; payload: Record<string, unknown>;
  providerRef: string | null; error: string | null;
}

interface IssueRow {
  id: string; sales_invoice_id: string; sales_invoice_name: string;
  provider: string; status: string; payload: Record<string, unknown>;
  provider_ref: string | null; error: string | null;
}
const toIssue = (r: IssueRow): EInvoiceIssue => ({
  id: r.id, salesInvoiceId: r.sales_invoice_id, salesInvoiceName: r.sales_invoice_name,
  provider: r.provider, status: r.status, payload: r.payload,
  providerRef: r.provider_ref, error: r.error,
});

/**
 * Mapping payload hóa đơn điện tử từ Sales Invoice đã ghi sổ.
 * Đây là payload nội bộ gửi nhà cung cấp qua hook; định dạng pháp lý cuối
 * cùng do nhà cung cấp/kế toán xác nhận, hệ thống không tự khẳng định.
 */
export async function buildEInvoicePayload(
  client: PoolClient, tenantId: string, salesInvoiceId: string,
): Promise<{ name: string; payload: Record<string, unknown> }> {
  const doc = await client.query<{ name: string; docstatus: number; data: Record<string, unknown> }>(
    `SELECT name, docstatus, data FROM document
     WHERE tenant_id = $1 AND id = $2 AND doctype = 'Sales Invoice'`,
    [tenantId, salesInvoiceId]);
  const row = doc.rows[0];
  if (!row) throw new KernelError("NOT_FOUND", "Không tìm thấy hóa đơn bán hàng");
  if (row.docstatus !== 1) {
    throw new KernelError("DOCSTATUS_INVALID",
      "Chỉ phát hành hóa đơn điện tử cho hóa đơn đã ghi sổ");
  }
  const children = async (fieldname: string) => {
    const r = await client.query<{ data: Record<string, unknown> }>(
      `SELECT data FROM document_child
       WHERE tenant_id = $1 AND parent_id = $2 AND fieldname = $3 ORDER BY idx`,
      [tenantId, salesInvoiceId, fieldname]);
    return r.rows.map((c) => c.data);
  };
  const setting = await getLocalizationSetting(client, tenantId);
  const d = row.data;
  const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
  return {
    name: row.name,
    payload: {
      invoiceName: row.name,
      company: str(d["company"]), customer: str(d["customer"]),
      postingDate: str(d["posting_date"]), currency: str(d["currency"] || "VND"),
      netTotal: str(d["net_total"]), totalTaxes: str(d["total_taxes"]),
      grandTotal: str(d["grand_total"]),
      items: (await children("items")).map((i) => ({
        itemCode: str(i["item_code"]), itemName: str(i["item_name"]),
        qty: str(i["qty"]), rate: str(i["rate"]), amount: str(i["amount"]),
      })),
      taxes: (await children("taxes")).map((t) => ({
        description: str(t["description"]), rate: str(t["rate"]),
        taxAmount: str(t["tax_amount"]),
      })),
      providerConfig: setting.einvoiceConfig,
    },
  };
}

/** Xếp hàng phát hành qua outbox; gọi lại cùng hóa đơn trả issue cũ (idempotent). */
export async function queueEInvoice(
  client: PoolClient, tenantId: string, salesInvoiceId: string,
): Promise<EInvoiceIssue> {
  const setting = await getLocalizationSetting(client, tenantId);
  if (!setting.einvoiceProvider) {
    throw new KernelError("VALIDATION",
      "Chưa cấu hình nhà cung cấp hóa đơn điện tử (einvoiceProvider)");
  }
  const existing = await client.query<IssueRow>(
    "SELECT * FROM einvoice_issue WHERE tenant_id = $1 AND sales_invoice_id = $2",
    [tenantId, salesInvoiceId]);
  if (existing.rows[0]) return toIssue(existing.rows[0]);
  const { name, payload } = await buildEInvoicePayload(client, tenantId, salesInvoiceId);
  const r = await client.query<IssueRow>(
    `INSERT INTO einvoice_issue
       (tenant_id, sales_invoice_id, sales_invoice_name, provider, payload)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [tenantId, salesInvoiceId, name, setting.einvoiceProvider, JSON.stringify(payload)]);
  const issue = toIssue(r.rows[0] as IssueRow);
  await emitOutbox(client, tenantId, "einvoice.issue_requested", {
    issueId: issue.id, salesInvoiceId, salesInvoiceName: name,
    provider: setting.einvoiceProvider,
  });
  return issue;
}

/** Ghi kết quả từ nhà cung cấp (webhook/callback tích hợp sau); không tự gọi ra ngoài. */
export async function recordEInvoiceResult(
  client: PoolClient, tenantId: string, issueId: string,
  result: { status: "issued" | "failed" | "cancelled"; providerRef?: string; error?: string },
): Promise<EInvoiceIssue> {
  const r = await client.query<IssueRow>(
    `UPDATE einvoice_issue SET status = $3, provider_ref = $4, error = $5, updated_at = now()
     WHERE tenant_id = $1 AND id = $2 RETURNING *`,
    [tenantId, issueId, result.status, result.providerRef ?? null, result.error ?? null]);
  if (!r.rows[0]) throw new KernelError("NOT_FOUND", "Không tìm thấy yêu cầu phát hành hóa đơn điện tử");
  return toIssue(r.rows[0]);
}

export async function listEInvoiceIssues(
  client: PoolClient, tenantId: string, limit = 50,
): Promise<EInvoiceIssue[]> {
  const r = await client.query<IssueRow>(
    `SELECT * FROM einvoice_issue WHERE tenant_id = $1
     ORDER BY created_at DESC LIMIT $2`, [tenantId, Math.min(limit, 200)]);
  return r.rows.map(toIssue);
}
