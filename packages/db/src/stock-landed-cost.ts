import { Decimal, KernelError } from "@hass/core";
import type { PoolClient } from "pg";
import { listChildren } from "./child.js";
import { getDocument, registerHooks, type DocumentRecord } from "./lifecycle.js";
import { emitOutbox } from "./outbox.js";
import { listStockLedger } from "./stock.js";
import {
  accountOrDefault, resolveStockCompany, setDocProjection, stockDecField,
  stockStr,
} from "./stock-entry.js";
import { revalueStockEntries } from "./stock-repost.js";
import "./period.js";

/**
 * Landed Cost Voucher (M6-X1): phân bổ chi phí vận chuyển/thuế phí vào
 * giá nhập của Purchase Receipt theo giá trị (Amount) hoặc số lượng (Qty),
 * định giá lại chuỗi SLE: phần còn tồn vào Stock, phần đã xuất vào COGS.
 * Hủy LCV bị chặn khi đã định giá lại (cần LCV âm điều chỉnh) để tránh
 * đảo chồng correction — ghi rõ thay vì hủy sai.
 */
async function submit(doc: DocumentRecord, client: PoolClient): Promise<void> {
  const tenantId = doc.tenantId;
  const company = await resolveStockCompany(client, tenantId, doc.data["company"]);
  const prName = stockStr(doc.data["purchase_receipt"]) ?? "";
  const prRows = await client.query<{ id: string; docstatus: number }>(
    `SELECT id, docstatus FROM document WHERE tenant_id=$1
       AND doctype='Purchase Receipt' AND name=$2`, [tenantId, prName]);
  const pr = prRows.rows[0];
  if (!pr) throw new KernelError("VALIDATION",
    `Phiếu nhập mua không tồn tại: ${prName}`, { purchase_receipt: prName });
  if (pr.docstatus !== 1) throw new KernelError("DOCSTATUS_INVALID",
    "Chỉ phân bổ chi phí cho phiếu nhập mua đã ghi sổ",
    { purchase_receipt: prName });
  const prDoc = await getDocument(client, tenantId, pr.id);
  void prDoc;
  const charges = await listChildren(client, tenantId, doc.id, "charges");
  if (charges.length === 0) throw new KernelError("VALIDATION",
    "Chưa có dòng chi phí", { charges: "Bắt buộc" });
  // Gom chi phí theo tài khoản đối ứng.
  const byAccount = new Map<string, Decimal>();
  let totalCharges = new Decimal(0);
  for (const row of charges) {
    const amount = stockDecField(row.data, "amount");
    if (amount.lte(0)) throw new KernelError("VALIDATION",
      "Số tiền chi phí phải lớn hơn 0", { amount: amount.toString() });
    const account = await accountOrDefault(client, tenantId, company.id,
      row.data["expense_account"] ?? doc.data["expense_account"],
      company.adjustment, "Chi phí landed cost");
    byAccount.set(account, (byAccount.get(account) ?? new Decimal(0)).plus(amount));
    totalCharges = totalCharges.plus(amount);
  }
  const entries = (await listStockLedger(client, tenantId, {
    voucherType: "Purchase Receipt", voucherId: prName, limit: 10000 }))
    .filter((e) => new Decimal(e.actualQty).gt(0) && !e.reversesEntryId);
  if (entries.length === 0) throw new KernelError("VALIDATION",
    "Phiếu nhập mua không có dòng nhập kho hiệu lực",
    { purchase_receipt: prName });
  const basis = stockStr(doc.data["distribution_basis"]) ?? "Amount";
  const weightOf = (e: typeof entries[number]) => basis === "Qty"
    ? new Decimal(e.actualQty)
    : new Decimal(e.stockValueDifference).abs();
  const totalWeight = entries.reduce(
    (s, e) => s.plus(weightOf(e)), new Decimal(0));
  if (totalWeight.lte(0)) throw new KernelError("VALIDATION",
    "Tổng cơ sở phân bổ bằng 0", { distribution_basis: basis });

  // Mỗi tài khoản chi phí định giá lại một lượt để GL đối ứng đúng tài khoản.
  for (const [account, accountTotal] of byAccount) {
    const groups = new Map<string, {
      itemId: string; warehouseId: string;
      rateOverrides: Map<string, string>;
      glCounterOverrides: Map<string, string>;
    }>();
    let allocated = new Decimal(0);
    for (const [index, entry] of entries.entries()) {
      const share = index === entries.length - 1
        ? accountTotal.minus(allocated)
        : accountTotal.times(weightOf(entry)).div(totalWeight)
            .toDecimalPlaces(4);
      allocated = allocated.plus(share);
      const qty = new Decimal(entry.actualQty);
      // Giá nhập hiệu lực sau các LCV trước = diff hiệu lực / qty.
      const oldRate = new Decimal(entry.stockValueDifference).div(qty);
      const newRate = oldRate.plus(share.div(qty));
      const key = `${entry.itemId}|${entry.warehouseId}`;
      const group = groups.get(key) ?? { itemId: entry.itemId,
        warehouseId: entry.warehouseId, rateOverrides: new Map(),
        glCounterOverrides: new Map() };
      // Nhiều dòng cùng entry không xảy ra; cộng dồn nếu trùng khóa entry.
      const prev = group.rateOverrides.get(entry.id);
      group.rateOverrides.set(entry.id, prev
        ? new Decimal(prev).plus(share.div(qty)).toString()
        : newRate.toString());
      group.glCounterOverrides.set(entry.id, account);
      groups.set(key, group);
    }
    for (const group of groups.values()) {
      await revalueStockEntries(client, tenantId, {
        companyId: company.id, itemId: group.itemId,
        warehouseId: group.warehouseId, rateOverrides: group.rateOverrides,
        glCounterOverrides: group.glCounterOverrides,
        voucherType: "Landed Cost Voucher", voucherId: doc.name,
        postingDate: stockStr(doc.data["posting_date"]) as string,
      });
    }
  }
  await setDocProjection(client, doc, {
    status: "Đã ghi sổ", total_charges: totalCharges.toString() });
  await emitOutbox(client, tenantId, "landed_cost.submitted",
    { name: doc.name, purchaseReceipt: prName,
      totalCharges: totalCharges.toString() });
}

/** Controller Landed Cost Voucher (M6-X1). */
export function registerLandedCostHooks(): void {
  registerHooks("Landed Cost Voucher", {
    validate: async (doc, client) => {
      await resolveStockCompany(client, doc.tenantId, doc.data["company"]);
      if (!stockStr(doc.data["posting_date"])) throw new KernelError("VALIDATION",
        "Thiếu ngày ghi sổ", { posting_date: "Bắt buộc" });
    },
    onSubmit: submit,
    beforeCancel: async () => {
      throw new KernelError("DOCSTATUS_INVALID",
        "Không hủy trực tiếp Landed Cost Voucher đã định giá lại; tạo LCV điều chỉnh âm thay thế");
    },
  });
}
