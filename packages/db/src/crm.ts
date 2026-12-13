import { KernelError } from "@hass/core";
import { opportunityDef } from "@hass/meta";
import type { PoolClient } from "pg";
import {
  createDocument, getDocument, registerHooks, type DocumentRecord,
} from "./lifecycle.js";
import { emitOutbox } from "./outbox.js";
import { createCustomer, getCustomer } from "./parties.js";
import { setDocProjection } from "./stock-entry.js";

/**
 * CRM (M7-X2 parity): Lead → Opportunity (tạo khách hàng nếu chưa có)
 * → Quotation qua mapDocument. Opportunity ghi sổ như chứng từ bán,
 * tổng tiền server tính ở trading hooks dùng chung.
 */
const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 ? v : undefined;

export async function convertLeadToOpportunity(
  client: PoolClient, tenantId: string, leadId: string, ownerId: string,
  input?: { company?: string; opportunityAmount?: string; probability?: string },
): Promise<DocumentRecord> {
  const lead = await getDocument(client, tenantId, leadId);
  if (lead.doctype !== "Lead") {
    throw new KernelError("VALIDATION", "Chỉ chuyển đổi từ Lead");
  }
  if (lead.data["status"] === "Đã chuyển đổi") {
    throw new KernelError("DOCSTATUS_INVALID",
      `Lead ${lead.name} đã được chuyển đổi trước đó`);
  }
  const customerName = str(lead.data["company_name"])
    ?? str(lead.data["lead_name"]) ?? "";
  if (!(await getCustomer(client, tenantId, customerName))) {
    await createCustomer(client, tenantId, { name: customerName });
  }
  const company = input?.company ?? str(lead.data["company"]);
  if (!company) {
    throw new KernelError("VALIDATION",
      "Thiếu công ty phụ trách để tạo cơ hội", { company: "Bắt buộc" });
  }
  const opportunity = await createDocument(client, tenantId, opportunityDef, {
    company, customer: customerName, lead: lead.name,
    posting_date: new Date().toISOString().slice(0, 10),
    status: "Đang theo đuổi", sales_stage: "Tiếp cận",
    ...(input?.opportunityAmount
      ? { opportunity_amount: input.opportunityAmount } : {}),
    ...(input?.probability ? { probability: input.probability } : {}),
  }, ownerId);
  await client.query(
    `UPDATE document SET data = data || '{"status":"Đã chuyển đổi"}'::jsonb,
       version = version + 1, updated_at = now()
     WHERE tenant_id = $1 AND id = $2`,
    [tenantId, leadId]);
  await emitOutbox(client, tenantId, "lead.converted", {
    lead: lead.name, opportunity: opportunity.name, customer: customerName,
  });
  return opportunity;
}

export function registerCrmHooks(): void {
  registerHooks("Opportunity", {
    validate: async (doc, client) => {
      const customer = str(doc.data["customer"]) ?? "";
      if (!(await getCustomer(client, doc.tenantId, customer))) {
        throw new KernelError("VALIDATION",
          `Khách hàng không tồn tại: ${customer}`, { customer });
      }
    },
    beforeSubmit: async (doc, client) => {
      const lines = await client.query(
        `SELECT 1 FROM document_child WHERE tenant_id=$1 AND parent_id=$2
         AND fieldname='items' LIMIT 1`, [doc.tenantId, doc.id]);
      if (lines.rows.length === 0) {
        throw new KernelError("VALIDATION",
          "Cơ hội cần ít nhất 1 dòng hàng dự kiến để báo giá",
          { items: "Bắt buộc" });
      }
    },
    onSubmit: async (doc, client) => {
      await setDocProjection(client, doc, { status: "Đang theo đuổi" });
    },
    onCancel: async (doc, client) => {
      await setDocProjection(client, doc, { status: "Đã hủy" });
    },
  });
}

