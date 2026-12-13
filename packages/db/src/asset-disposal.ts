import { Decimal, KernelError, prorataDepreciation } from "@hass/core";
import type { PoolClient } from "pg";
import { createAccount, findAccount, listAccounts } from "./accounts.js";
import {
  assetDecOr, assetStr, requireAsset, writeAssetEvent,
} from "./asset.js";
import { postGL, reverseGL, type GLEntryInput } from "./gl.js";
import { registerHooks, type DocumentRecord } from "./lifecycle.js";
import { resolveStockCompany, setDocProjection } from "./stock-entry.js";

/** Thanh lý/bán tài sản (M8-T06, §4.9): khấu hao prorata theo ngày đến
 * ngày thanh lý, rồi Dr Hao mòn + Dr Tiền/Phải thu, Cr Nguyên giá,
 * chênh lệch lãi 7110 / lỗ 8110. Một voucher GL cân tuyệt đối. */
async function accountOrCreate(client: PoolClient, tenantId: string,
  companyId: string, number: string, name: string, rootType: string,
  parentNumber: string): Promise<string> {
  try {
    return (await findAccount(client, tenantId, companyId, number)).id;
  } catch {
    const parent = (await listAccounts(client, tenantId, companyId))
      .find((a) => a.accountNumber === parentNumber);
    const created = await createAccount(client, tenantId, {
      companyId, accountNumber: number, name, rootType,
      ...(parent ? { parentId: parent.id } : {}),
    });
    return created.id;
  }
}

async function submitDisposal(doc: DocumentRecord, client: PoolClient): Promise<void> {
  const tenantId = doc.tenantId;
  const company = await resolveStockCompany(client, tenantId, doc.data["company"]);
  const rec = await requireAsset(client, tenantId, assetStr(doc.data["asset"]));
  if (rec.status !== "in_use") {
    throw new KernelError("DOCSTATUS_INVALID",
      `Tài sản ${rec.name} không ở trạng thái đang sử dụng`);
  }
  const date = assetStr(doc.data["disposal_date"]) as string;
  const proceeds = assetDecOr(doc.data["proceeds"], "0");
  if (proceeds.lt(0)) throw new KernelError("VALIDATION",
    "Số tiền thu về không âm", { proceeds: "≥ 0" });
  const cost = new Decimal(rec.cost);
  const accumulated = new Decimal(rec.accumulatedDepreciation);
  const salvage = new Decimal(rec.salvageValue);
  // Kỳ pending kế tiếp cho biết mức khấu hao tháng hiện hành.
  const next = await client.query<{ amount: string; schedule_date: string }>(
    `SELECT amount::text, schedule_date::text FROM depreciation_schedule
     WHERE tenant_id=$1 AND asset_name=$2 AND status='pending'
     ORDER BY schedule_idx LIMIT 1`, [tenantId, rec.name]);
  let prorata = new Decimal(0);
  if (next.rows[0]) {
    const periodStart = `${date.slice(0, 8)}01`;
    prorata = new Decimal(prorataDepreciation({
      monthlyAmount: next.rows[0].amount,
      fromDate: periodStart, toDate: date, precision: 2,
    }));
    const cap = cost.minus(salvage).minus(accumulated);
    if (prorata.gt(cap)) prorata = cap;
    if (prorata.lt(0)) prorata = new Decimal(0);
  }
  const nbv = cost.minus(accumulated).minus(prorata);
  const gainLoss = proceeds.minus(nbv);
  const fixed = await accountOrCreate(client, tenantId, company.id,
    "2110", "Nguyên giá TSCĐ", "Asset", "2100");
  const accum = await accountOrCreate(client, tenantId, company.id,
    "2140", "Hao mòn lũy kế", "Asset", "2100");
  const depExpense = await accountOrCreate(client, tenantId, company.id,
    "6350", "Chi phí khấu hao", "Expense", "6000");
  const entries: GLEntryInput[] = [];
  if (accumulated.gt(0)) entries.push(
    { accountId: accum, debit: accumulated.toString(), against: rec.name });
  if (prorata.gt(0)) entries.push(
    { accountId: depExpense, debit: prorata.toString(), against: rec.name });
  if (proceeds.gt(0)) {
    const proceedsAccount = await findAccount(client, tenantId, company.id,
      assetStr(doc.data["proceeds_account"]) ?? "1110");
    entries.push({ accountId: proceedsAccount.id,
      debit: proceeds.toString(), against: rec.name });
  }
  if (gainLoss.lt(0)) {
    const loss = await accountOrCreate(client, tenantId, company.id,
      "8110", "Chi phí khác (lỗ thanh lý TSCĐ)", "Expense", "6000");
    entries.push({ accountId: loss, debit: gainLoss.abs().toString(), against: rec.name });
  }
  entries.push({ accountId: fixed, credit: cost.toString(), against: rec.name });
  if (gainLoss.gt(0)) {
    const gain = await accountOrCreate(client, tenantId, company.id,
      "7110", "Thu nhập khác (lãi thanh lý TSCĐ)", "Income", "5000");
    entries.push({ accountId: gain, credit: gainLoss.toString(), against: rec.name });
  }
  await postGL(client, tenantId, {
    companyId: company.id, postingDate: date,
    voucherType: "Asset Disposal", voucherId: doc.name,
  }, entries);
  const pending = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM depreciation_schedule
     WHERE tenant_id=$1 AND asset_name=$2 AND status='pending'`,
    [tenantId, rec.name]);
  await client.query(
    `UPDATE depreciation_schedule SET status='cancelled'
     WHERE tenant_id=$1 AND asset_name=$2 AND status='pending'`,
    [tenantId, rec.name]);
  await client.query(
    `UPDATE asset_record SET status='disposed',
       accumulated_depreciation=accumulated_depreciation+$3, updated_at=now()
     WHERE tenant_id=$1 AND name=$2`,
    [tenantId, rec.name, prorata.toString()]);
  const docRow = await client.query<{ id: string; data: Record<string, unknown> }>(
    `SELECT id, data FROM document WHERE tenant_id=$1
       AND doctype='Asset' AND name=$2`, [tenantId, rec.name]);
  if (docRow.rows[0]) {
    await setDocProjection(client, {
      id: docRow.rows[0].id, tenantId, doctype: "Asset", name: rec.name,
      docstatus: 1, version: 0, ownerId: "", amendedFrom: null,
      data: docRow.rows[0].data, custom: {},
    }, { status: "Đã thanh lý", net_book_value: "0" });
  }
  await writeAssetEvent(client, tenantId, {
    assetName: rec.name, eventType: "Thanh lý", eventDate: date,
    voucherType: "Asset Disposal", voucherId: doc.name,
    amount: proceeds.toString(),
    details: { gainLoss: gainLoss.toFixed(2), prorata: prorata.toFixed(2),
      buyer: assetStr(doc.data["buyer"]) ?? null },
  });
  await setDocProjection(client, doc, {
    prorata_depreciation: prorata.toFixed(2),
    net_book_value_at_disposal: nbv.toFixed(2),
    gain_loss: gainLoss.toFixed(2),
    cancelled_pending_periods: Number(pending.rows[0]?.n ?? 0),
  });
}

async function cancelDisposal(doc: DocumentRecord, client: PoolClient): Promise<void> {
  const tenantId = doc.tenantId;
  const company = await resolveStockCompany(client, tenantId, doc.data["company"]);
  const date = assetStr(doc.data["disposal_date"]) as string;
  const assetName = assetStr(doc.data["asset"]) as string;
  await reverseGL(client, tenantId, {
    companyId: company.id, postingDate: date,
    voucherType: "Asset Disposal", voucherId: doc.name,
  }, date);
  const prorata = assetDecOr(doc.data["prorata_depreciation"], "0");
  await client.query(
    `UPDATE asset_record SET status='in_use',
       accumulated_depreciation=accumulated_depreciation-$3, updated_at=now()
     WHERE tenant_id=$1 AND name=$2`, [tenantId, assetName, prorata.toString()]);
  const docRow = await client.query<{ id: string; data: Record<string, unknown> }>(
    `SELECT id, data FROM document WHERE tenant_id=$1
       AND doctype='Asset' AND name=$2`, [tenantId, assetName]);
  if (docRow.rows[0]) {
    await setDocProjection(client, {
      id: docRow.rows[0].id, tenantId, doctype: "Asset", name: assetName,
      docstatus: 1, version: 0, ownerId: "", amendedFrom: null,
      data: docRow.rows[0].data, custom: {},
    }, { status: "Đang sử dụng" });
  }
  const periods = Number(doc.data["cancelled_pending_periods"] ?? 0);
  if (periods > 0) {
    // Khôi phục lịch pending: tạo lại đúng số kỳ còn lại từ tháng thanh lý.
    await client.query(
      `INSERT INTO depreciation_schedule (tenant_id, asset_name, schedule_idx,
         schedule_date, amount, accumulated_after, net_book_value_after, status)
       SELECT tenant_id, asset_name, schedule_idx, schedule_date, amount,
         accumulated_after, net_book_value_after, 'pending'
       FROM depreciation_schedule
       WHERE tenant_id=$1 AND asset_name=$2 AND status='cancelled'
       ON CONFLICT (tenant_id, asset_name, schedule_idx)
       DO UPDATE SET status='pending'`,
      [tenantId, assetName]);
  }
  await writeAssetEvent(client, tenantId, {
    assetName, eventType: "Hủy thanh lý", eventDate: date,
    voucherType: "Asset Disposal", voucherId: doc.name,
  });
}

export function registerAssetDisposalHooks(): void {
  registerHooks("Asset Disposal", {
    onSubmit: submitDisposal, onCancel: cancelDisposal,
  });
}
