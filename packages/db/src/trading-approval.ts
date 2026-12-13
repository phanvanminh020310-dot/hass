import { Decimal, KernelError, type WorkflowDef } from "@hass/core";
import type { PoolClient } from "pg";
import { getDocument, type DocumentRecord } from "./lifecycle.js";
import { setDocProjection } from "./stock-entry.js";
import { getTradingSetting } from "./trading-setting.js";
import { applyWorkflowTransition } from "./workflow.js";

/**
 * Phê duyệt Purchase Order theo giá trị (M7-T06, workflow M1-T13):
 * PO grand_total > ngưỡng cấu hình phải được duyệt trước khi ghi sổ;
 * người tạo không tự duyệt được (forbidSelfApproval).
 */
export const PO_APPROVAL_WORKFLOW: WorkflowDef = {
  name: "Phê duyệt đơn mua",
  doctype: "Purchase Order",
  initialState: "Nháp",
  states: ["Nháp", "Chờ duyệt", "Đã duyệt", "Từ chối"],
  transitions: [
    { from: "Nháp", to: "Chờ duyệt", action: "Gửi duyệt",
      roles: ["System Manager", "Stock User", "Accountant"] },
    { from: "Từ chối", to: "Chờ duyệt", action: "Gửi duyệt",
      roles: ["System Manager", "Stock User", "Accountant"] },
    { from: "Chờ duyệt", to: "Đã duyệt", action: "Duyệt",
      roles: ["System Manager", "Accountant"], forbidSelfApproval: true },
    { from: "Chờ duyệt", to: "Từ chối", action: "Từ chối",
      roles: ["System Manager", "Accountant"], forbidSelfApproval: true },
  ],
};

export interface ApprovalActor { id: string; roles: string[] }

async function transitionPo(
  client: PoolClient, tenantId: string, poId: string,
  action: string, actor: ApprovalActor,
): Promise<DocumentRecord> {
  const doc = await getDocument(client, tenantId, poId);
  if (doc.doctype !== "Purchase Order") {
    throw new KernelError("VALIDATION", "Chỉ áp dụng cho Purchase Order");
  }
  if (doc.docstatus !== 0) {
    throw new KernelError("DOCSTATUS_INVALID",
      "Chỉ phê duyệt đơn mua ở trạng thái Nháp");
  }
  const state = await applyWorkflowTransition(
    client, tenantId, PO_APPROVAL_WORKFLOW, poId, action, actor);
  const fresh = await getDocument(client, tenantId, poId);
  await setDocProjection(client, fresh, {
    approval_status: state,
    ...(state === "Đã duyệt" ? { approved_by: actor.id } : {}),
  });
  return getDocument(client, tenantId, poId);
}

export function requestPoApproval(
  client: PoolClient, tenantId: string, poId: string, actor: ApprovalActor,
): Promise<DocumentRecord> {
  return transitionPo(client, tenantId, poId, "Gửi duyệt", actor);
}
export function approvePo(
  client: PoolClient, tenantId: string, poId: string, actor: ApprovalActor,
): Promise<DocumentRecord> {
  return transitionPo(client, tenantId, poId, "Duyệt", actor);
}
export function rejectPo(
  client: PoolClient, tenantId: string, poId: string, actor: ApprovalActor,
): Promise<DocumentRecord> {
  return transitionPo(client, tenantId, poId, "Từ chối", actor);
}

/** Chặn ghi sổ PO vượt ngưỡng chưa được duyệt (gọi trong beforeSubmit). */
export async function assertPoApproved(
  client: PoolClient, doc: DocumentRecord,
): Promise<void> {
  const setting = await getTradingSetting(client, doc.tenantId);
  const threshold = new Decimal(setting.poApprovalThreshold);
  const grand = new Decimal(
    typeof doc.data["grand_total"] === "string" ? doc.data["grand_total"] : "0");
  if (threshold.lte(0) || grand.lte(threshold)) {
    if (doc.data["approval_status"] === undefined) {
      doc.data["approval_status"] = "Không cần duyệt";
    }
    return;
  }
  if (doc.data["approval_status"] !== "Đã duyệt") {
    throw new KernelError("VALIDATION",
      `Đơn mua ${grand.toString()} vượt ngưỡng phê duyệt ${threshold.toString()}: cần được duyệt trước khi ghi sổ`,
      { approval_status: "Chờ duyệt" });
  }
}
