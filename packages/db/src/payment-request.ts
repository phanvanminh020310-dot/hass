import { Decimal, KernelError } from "@hass/core";
import { paymentEntryDef } from "@hass/meta";
import type { PoolClient } from "pg";
import { syncChildren } from "./child.js";
import {
  createDocument, getDocument, registerHooks, type DocumentRecord,
} from "./lifecycle.js";
import { decField, resolvePaymentCompany, str } from "./payment-queries.js";

/** Yêu cầu thanh toán (M5-X2): gửi yêu cầu → tạo phiếu thu/chi → Đã thanh toán. */
export function registerPaymentRequestHooks(): void {
  registerHooks("Payment Request", {
    validate: async (doc, client) => {
      await resolvePaymentCompany(client, doc.tenantId, doc.data["company"]);
      if (decField(doc.data, "amount").lte(0)) {
        throw new KernelError("VALIDATION", "Số tiền yêu cầu phải lớn hơn 0",
          { amount: "Phải > 0" });
      }
      if (!str(doc.data["party"])) {
        throw new KernelError("VALIDATION", "Thiếu đối tác", { party: "Bắt buộc" });
      }
    },
    beforeSubmit: async (doc, client) => {
      doc.data["status"] = "Đã yêu cầu";
      await client.query("UPDATE document SET data=$3 WHERE tenant_id=$1 AND id=$2",
        [doc.tenantId, doc.id, JSON.stringify(doc.data)]);
    },
    onCancel: async (doc, client) => {
      doc.data["status"] = "Đã hủy";
      await client.query("UPDATE document SET data=$3 WHERE tenant_id=$1 AND id=$2",
        [doc.tenantId, doc.id, JSON.stringify(doc.data)]);
    },
  });
}

/** Tạo Payment Entry nháp từ yêu cầu đã ghi sổ, phân bổ sẵn vào hóa đơn tham chiếu. */
export async function createPaymentFromRequest(
  client: PoolClient, tenantId: string, requestId: string, ownerId: string,
  input: { accountCode?: string; postingDate?: string },
): Promise<DocumentRecord> {
  const request = await getDocument(client, tenantId, requestId);
  if (request.doctype !== "Payment Request") {
    throw new KernelError("VALIDATION", "Chứng từ không phải Payment Request");
  }
  if (request.docstatus !== 1) {
    throw new KernelError("DOCSTATUS_INVALID",
      "Chỉ tạo phiếu từ yêu cầu thanh toán đã ghi sổ");
  }
  if (request.data["status"] === "Đã thanh toán") {
    throw new KernelError("VALIDATION", "Yêu cầu thanh toán đã được thanh toán",
      { status: "Đã thanh toán" });
  }
  const partyType = str(request.data["party_type"]) ?? "Customer";
  const isReceive = partyType === "Customer";
  const amount = decField(request.data, "amount");
  const accountCode = input.accountCode ?? "1120";
  const pe = await createDocument(client, tenantId, paymentEntryDef, {
    payment_type: isReceive ? "Receive" : "Pay",
    company: String(request.data["company"] ?? ""),
    posting_date: input.postingDate ?? String(request.data["posting_date"] ?? ""),
    party_type: partyType, party: String(request.data["party"] ?? ""),
    ...(isReceive ? { paid_to: accountCode } : { paid_from: accountCode }),
    paid_amount: amount.toString(),
    currency: str(request.data["currency"]) ?? "VND",
    payment_request: request.name,
    reference_no: request.name,
  }, ownerId);
  const referenceName = str(request.data["reference_name"]);
  if (referenceName) {
    await syncChildren(client, tenantId, pe.id, "references", [{
      data: {
        reference_doctype: str(request.data["reference_doctype"])
          ?? (isReceive ? "Sales Invoice" : "Purchase Invoice"),
        reference_name: referenceName,
        allocated_amount: new Decimal(amount).toString(),
      },
    }]);
  }
  return pe;
}

/** Đồng bộ trạng thái yêu cầu khi phiếu thu/chi ghi sổ/hủy (gọi từ payment controller). */
export async function syncPaymentRequestStatus(
  client: PoolClient, tenantId: string, paymentDoc: DocumentRecord,
  status: "Đã thanh toán" | "Đã yêu cầu",
): Promise<void> {
  const requestName = str(paymentDoc.data["payment_request"]);
  if (!requestName) return;
  const r = await client.query<{ id: string; data: Record<string, unknown> }>(
    `SELECT id, data FROM document
     WHERE tenant_id=$1 AND doctype='Payment Request' AND name=$2 FOR UPDATE`,
    [tenantId, requestName]);
  const row = r.rows[0];
  if (!row) return;
  row.data["status"] = status;
  row.data["payment_entry"] = status === "Đã thanh toán" ? paymentDoc.name : "";
  await client.query("UPDATE document SET data=$3 WHERE tenant_id=$1 AND id=$2",
    [tenantId, row.id, JSON.stringify(row.data)]);
}
