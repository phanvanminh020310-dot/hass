import type { PoolClient } from "pg";

/** Cấu hình mua/bán theo tenant: allowance §4.10, credit limit, ngưỡng duyệt PO. */
export interface TradingSetting {
  overDeliveryAllowancePercent: string;
  overBillingAllowancePercent: string;
  overReceiptAllowancePercent: string;
  creditLimitAction: "Block" | "Warn" | "Ignore";
  poApprovalThreshold: string;
}

export async function getTradingSetting(
  client: PoolClient, tenantId: string,
): Promise<TradingSetting> {
  const r = await client.query<{
    over_delivery_allowance_percent: string;
    over_billing_allowance_percent: string;
    over_receipt_allowance_percent: string;
    credit_limit_action: TradingSetting["creditLimitAction"];
    po_approval_threshold: string;
  }>("SELECT * FROM trading_setting WHERE tenant_id = $1", [tenantId]);
  const row = r.rows[0];
  return {
    overDeliveryAllowancePercent: row?.over_delivery_allowance_percent ?? "0",
    overBillingAllowancePercent: row?.over_billing_allowance_percent ?? "0",
    overReceiptAllowancePercent: row?.over_receipt_allowance_percent ?? "0",
    creditLimitAction: row?.credit_limit_action ?? "Block",
    poApprovalThreshold: row?.po_approval_threshold ?? "0",
  };
}

export async function setTradingSetting(
  client: PoolClient, tenantId: string, patch: Partial<TradingSetting>,
): Promise<TradingSetting> {
  const current = await getTradingSetting(client, tenantId);
  const next = { ...current, ...patch };
  await client.query(
    `INSERT INTO trading_setting (tenant_id, over_delivery_allowance_percent,
       over_billing_allowance_percent, over_receipt_allowance_percent,
       credit_limit_action, po_approval_threshold)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (tenant_id) DO UPDATE SET
       over_delivery_allowance_percent=EXCLUDED.over_delivery_allowance_percent,
       over_billing_allowance_percent=EXCLUDED.over_billing_allowance_percent,
       over_receipt_allowance_percent=EXCLUDED.over_receipt_allowance_percent,
       credit_limit_action=EXCLUDED.credit_limit_action,
       po_approval_threshold=EXCLUDED.po_approval_threshold, updated_at=now()`,
    [tenantId, next.overDeliveryAllowancePercent, next.overBillingAllowancePercent,
     next.overReceiptAllowancePercent, next.creditLimitAction, next.poApprovalThreshold]);
  return next;
}

