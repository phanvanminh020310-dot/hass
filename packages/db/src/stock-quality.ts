import { KernelError } from "@hass/core";
import type { PoolClient } from "pg";
import { registerHooks } from "./lifecycle.js";
import { resolveStockCompany, stockStr } from "./stock-entry.js";
import "./period.js";

/**
 * Quality Inspection (M6-X4, parity ERPNext): mặt hàng bật
 * inspection_required_before_purchase/delivery thì dòng Purchase Receipt/
 * Delivery Note phải gắn QI đã ghi sổ, đúng mặt hàng, trạng thái Accepted.
 */
export async function assertQualityInspection(
  client: PoolClient, tenantId: string, input: {
    itemId: string; itemCode: string; kind: "purchase" | "delivery";
    qualityInspection: unknown;
  },
): Promise<void> {
  const item = (await client.query<{
    inspection_required_before_purchase: boolean;
    inspection_required_before_delivery: boolean;
  }>(`SELECT inspection_required_before_purchase,
        inspection_required_before_delivery
      FROM item WHERE tenant_id=$1 AND id=$2`,
    [tenantId, input.itemId])).rows[0];
  const required = input.kind === "purchase"
    ? item?.inspection_required_before_purchase
    : item?.inspection_required_before_delivery;
  if (!required) return;
  const qiName = stockStr(input.qualityInspection);
  if (!qiName) throw new KernelError("VALIDATION",
    `Mặt hàng ${input.itemCode} yêu cầu kiểm tra chất lượng trước khi ${
      input.kind === "purchase" ? "nhập" : "xuất"} kho`,
    { quality_inspection: "Bắt buộc" });
  const qi = (await client.query<{ docstatus: number; data: Record<string, unknown> }>(
    `SELECT docstatus, data FROM document WHERE tenant_id=$1
       AND doctype='Quality Inspection' AND name=$2`, [tenantId, qiName])).rows[0];
  if (!qi) throw new KernelError("VALIDATION",
    `Phiếu kiểm tra chất lượng không tồn tại: ${qiName}`,
    { quality_inspection: qiName });
  if (qi.docstatus !== 1) throw new KernelError("VALIDATION",
    `Phiếu kiểm tra chất lượng ${qiName} chưa ghi sổ`,
    { quality_inspection: qiName });
  if (stockStr(qi.data["item_code"]) !== input.itemCode) {
    throw new KernelError("VALIDATION",
      `Phiếu kiểm tra chất lượng ${qiName} không thuộc mặt hàng ${input.itemCode}`,
      { quality_inspection: qiName });
  }
  if (stockStr(qi.data["status"]) !== "Accepted") {
    throw new KernelError("VALIDATION",
      `Hàng ${input.itemCode} chưa đạt kiểm tra chất lượng (${qiName}: ${
        stockStr(qi.data["status"]) ?? "chưa có kết quả"})`,
      { quality_inspection: qiName });
  }
}

/** Controller Quality Inspection (M6-X4). */
export function registerQualityInspectionHooks(): void {
  registerHooks("Quality Inspection", {
    validate: async (doc, client) => {
      await resolveStockCompany(client, doc.tenantId, doc.data["company"]);
      const status = stockStr(doc.data["status"]);
      if (status && !["Accepted", "Rejected"].includes(status)) {
        throw new KernelError("VALIDATION",
          "Kết quả kiểm tra phải là Accepted hoặc Rejected",
          { status });
      }
    },
    onSubmit: async (doc, client) => {
      if (!stockStr(doc.data["status"])) throw new KernelError("VALIDATION",
        "Chưa có kết quả kiểm tra chất lượng", { status: "Bắt buộc" });
      void client;
    },
  });
}
