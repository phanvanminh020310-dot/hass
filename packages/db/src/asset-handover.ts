import { KernelError } from "@hass/core";
import type { PoolClient } from "pg";
import { assetStr } from "./asset.js";
import { applyAssetMovement } from "./asset-ops.js";
import { listChildren } from "./child.js";
import { registerHooks, type DocumentRecord } from "./lifecycle.js";
import { resolveStockCompany } from "./stock-entry.js";

/** Phiếu bàn giao tài sản (M8-T08): child table nhiều tài sản, bắt buộc
 * ký xác nhận hai bên; submit sinh điều chuyển cho từng dòng. */
async function submitHandover(doc: DocumentRecord, client: PoolClient): Promise<void> {
  if (doc.data["confirmed"] !== true) {
    throw new KernelError("VALIDATION",
      "Phiếu bàn giao cần hai bên ký xác nhận trước khi ghi sổ",
      { confirmed: "Bắt buộc xác nhận" });
  }
  const company = await resolveStockCompany(client, doc.tenantId, doc.data["company"]);
  const lines = await listChildren(client, doc.tenantId, doc.id, "items");
  if (lines.length === 0) {
    throw new KernelError("VALIDATION", "Phiếu bàn giao chưa có tài sản",
      { items: "Bắt buộc" });
  }
  const toLocation = assetStr(doc.data["to_location"]);
  const toCustodian = assetStr(doc.data["to_custodian"]);
  for (const line of lines) {
    await applyAssetMovement(client, doc.tenantId, {
      assetName: assetStr(line.data["asset"]) as string,
      companyId: company.id,
      date: assetStr(doc.data["handover_date"]) as string,
      ...(toLocation ? { toLocation } : {}),
      ...(toCustodian ? { toCustodian } : {}),
      voucherType: "Asset Handover", voucherId: doc.name,
    });
  }
}

export function registerAssetHandoverHooks(): void {
  registerHooks("Asset Handover", { onSubmit: submitHandover });
}
