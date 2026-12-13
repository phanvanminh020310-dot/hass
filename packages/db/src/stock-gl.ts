import { Decimal, KernelError } from "@hass/core";
import type { PoolClient } from "pg";
import { postGL, type GLEntryInput } from "./gl.js";
import "./period.js";

/** GL kho vĩnh viễn (§4.7): cặp Stock ↔ đối ứng (COGS/SRBNB/điều chỉnh). */
export async function companyStockAccounts(
  client: PoolClient,
  tenantId: string,
  companyId: string,
): Promise<{ stock: string | null; cogs: string | null }> {
  const r = await client.query<{ stock_account_id: string | null; cogs_account_id: string | null }>(
    `SELECT stock_account_id, cogs_account_id FROM company
     WHERE tenant_id=$1 AND id=$2`,
    [tenantId, companyId],
  );
  return { stock: r.rows[0]?.stock_account_id ?? null, cogs: r.rows[0]?.cogs_account_id ?? null };
}

/** GL một movement: diff>0 Dr Stock/Cr Đối ứng; diff<0 Dr Đối ứng/Cr Stock. */
export async function postMovementGL(
  client: PoolClient,
  tenantId: string,
  input: {
    companyId: string;
    postingDate: string;
    voucherType: string;
    voucherId: string;
    voucherLineId?: string | null;
    diff: Decimal;
    counterAccountId: string;
    stockAccountId: string;
    remarks: string;
    fallbackDate?: string;
  },
): Promise<void> {
  // GL numeric(18,4): làm tròn tiền 4dp ROUND_HALF_UP; chênh nhỏ hơn bỏ qua
  // (nằm trong ngưỡng round-off §4.5), tránh dòng GL 0 vi phạm CHECK.
  if (input.counterAccountId === input.stockAccountId) return; // chuyển kho cùng TK: GL ròng 0
  const rounded = input.diff.toDecimalPlaces(4);
  if (rounded.isZero()) return;
  const amount = rounded.abs().toString();
  const entries: GLEntryInput[] = rounded.gt(0)
    ? [
        { accountId: input.stockAccountId, debit: amount, remarks: input.remarks },
        { accountId: input.counterAccountId, credit: amount, remarks: input.remarks },
      ]
    : [
        { accountId: input.counterAccountId, debit: amount, remarks: input.remarks },
        { accountId: input.stockAccountId, credit: amount, remarks: input.remarks },
      ];
  const voucher = {
    companyId: input.companyId,
    postingDate: input.postingDate,
    voucherType: input.voucherType,
    voucherId: input.voucherId,
  };
  try {
    await postGL(
      client,
      tenantId,
      voucher,
      entries.map((e) => ({
        ...e,
        ...(input.voucherLineId ? { voucherLineId: input.voucherLineId } : {}),
      })),
    );
  } catch (error) {
    // §4.7 bước 3: kỳ gốc đã khóa → ghi chênh lệch vào ngày hiện hành.
    if (
      error instanceof KernelError &&
      error.code === "PERIOD_CLOSED" &&
      input.fallbackDate &&
      input.fallbackDate !== input.postingDate
    ) {
      await postGL(client, tenantId, { ...voucher, postingDate: input.fallbackDate }, entries);
      return;
    }
    throw error;
  }
}
