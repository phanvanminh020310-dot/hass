import { KernelError } from "@hass/core";
import type { PoolClient } from "pg";

export interface AccountRecord {
  id: string; companyId: string; accountNumber: string; name: string;
  parentId: string | null; path: string; rootType: string;
  accountType: string | null; isGroup: boolean; currency: string | null; disabled: boolean;
}
interface Row { id: string; company_id: string; account_number: string; name: string;
  parent_id: string | null; path: string; root_type: string; account_type: string | null;
  is_group: boolean; currency: string | null; disabled: boolean }
const COLS = "id, company_id, account_number, name, parent_id, path::text AS path, root_type, account_type, is_group, currency, disabled";
function toRecord(r: Row): AccountRecord {
  return { id: r.id, companyId: r.company_id, accountNumber: r.account_number, name: r.name,
    parentId: r.parent_id, path: r.path, rootType: r.root_type, accountType: r.account_type,
    isGroup: r.is_group, currency: r.currency, disabled: r.disabled };
}
function label(accountNumber: string): string {
  return "a" + accountNumber.replace(/[^A-Za-z0-9_]/g, "_");
}
export async function getAccount(client: PoolClient, tenantId: string, id: string): Promise<AccountRecord> {
  const r = await client.query<Row>(`SELECT ${COLS} FROM account WHERE tenant_id=$1 AND id=$2`, [tenantId, id]);
  if (!r.rows[0]) throw new KernelError("NOT_FOUND", "Không tìm thấy tài khoản");
  return toRecord(r.rows[0]);
}
export async function findAccount(client: PoolClient, tenantId: string, companyId: string,
  ref: string): Promise<AccountRecord> {
  const r = await client.query<Row>(
    `SELECT ${COLS} FROM account WHERE tenant_id=$1 AND company_id=$2
     AND (account_number=$3 OR name=$3 OR id::text=$3) LIMIT 1`, [tenantId, companyId, ref]);
  if (!r.rows[0]) throw new KernelError("VALIDATION", `Tài khoản không tồn tại: ${ref}`, { account: "Không tồn tại" });
  return toRecord(r.rows[0]);
}
export async function createAccount(client: PoolClient, tenantId: string, input: {
  companyId: string; accountNumber: string; name: string; rootType: string;
  accountType?: string; isGroup?: boolean; parentId?: string; currency?: string;
}): Promise<AccountRecord> {
  let parentPath = "";
  if (input.parentId) {
    const parent = await getAccount(client, tenantId, input.parentId);
    if (!parent.isGroup) throw new KernelError("VALIDATION", "Tài khoản cha phải là tài khoản tổng hợp", { parentId: "Không phải nhóm" });
    if (parent.companyId !== input.companyId) throw new KernelError("VALIDATION", "Tài khoản cha khác công ty");
    parentPath = parent.path + ".";
  }
  const r = await client.query<Row>(
    `INSERT INTO account (tenant_id, company_id, account_number, name, parent_id, path, root_type, account_type, is_group, currency)
     VALUES ($1,$2,$3,$4,$5,$6::ltree,$7,$8,$9,$10) RETURNING ${COLS}`,
    [tenantId, input.companyId, input.accountNumber, input.name, input.parentId ?? null,
     parentPath + label(input.accountNumber), input.rootType, input.accountType ?? null,
     input.isGroup ?? false, input.currency ?? null]);
  return toRecord(r.rows[0] as Row);
}
export async function listAccounts(client: PoolClient, tenantId: string, companyId: string): Promise<AccountRecord[]> {
  const r = await client.query<Row>(
    `SELECT ${COLS} FROM account WHERE tenant_id=$1 AND company_id=$2 ORDER BY path`, [tenantId, companyId]);
  return r.rows.map(toRecord);
}
/** Di chuyển nhánh: cập nhật path của cả cây con bằng ltree (subpath). */
export async function moveAccount(client: PoolClient, tenantId: string, id: string, newParentId: string | null): Promise<AccountRecord> {
  const account = await getAccount(client, tenantId, id);
  let newParentPath = "";
  if (newParentId) {
    const parent = await getAccount(client, tenantId, newParentId);
    if (!parent.isGroup) throw new KernelError("VALIDATION", "Tài khoản cha mới phải là tài khoản tổng hợp");
    if (parent.path === account.path || parent.path.startsWith(account.path + ".")) {
      throw new KernelError("VALIDATION", "Không di chuyển tài khoản vào chính cây con của nó");
    }
    newParentPath = parent.path + ".";
  }
  const newPath = newParentPath + label(account.accountNumber);
  await client.query(
    `UPDATE account SET path = CASE WHEN path = $4::ltree THEN $3::ltree ELSE $3::ltree || subpath(path, nlevel($4::ltree)) END
     WHERE tenant_id=$1 AND company_id=$2 AND path <@ $4::ltree`,
    [tenantId, account.companyId, newPath, account.path]);
  await client.query("UPDATE account SET parent_id=$3 WHERE tenant_id=$1 AND id=$2",
    [tenantId, id, newParentId]);
  return getAccount(client, tenantId, id);
}
export async function deleteAccount(client: PoolClient, tenantId: string, id: string): Promise<void> {
  const account = await getAccount(client, tenantId, id);
  const children = await client.query("SELECT 1 FROM account WHERE tenant_id=$1 AND parent_id=$2 LIMIT 1", [tenantId, id]);
  if (children.rows.length > 0) throw new KernelError("VALIDATION", "Tài khoản còn tài khoản con, không xóa được");
  const hasGlTable = await client.query<{ ok: boolean }>("SELECT to_regclass('public.gl_entry') IS NOT NULL AS ok");
  if (hasGlTable.rows[0]?.ok) {
    const gl = await client.query("SELECT 1 FROM gl_entry WHERE tenant_id=$1 AND account_id=$2 LIMIT 1", [tenantId, id]);
    if (gl.rows.length > 0) throw new KernelError("VALIDATION", "Tài khoản đã có bút toán sổ cái, không xóa được");
  }
  void account;
  await client.query("DELETE FROM account WHERE tenant_id=$1 AND id=$2", [tenantId, id]);
}

export interface ChartTemplateNode {
  number: string; name: string; rootType: string; accountType?: string;
  isGroup?: boolean; children?: ChartTemplateNode[];
}
/** Mẫu COA cấu hình mặc định (doanh nghiệp thương mại); có thể truyền mẫu riêng. */
export const DEFAULT_CHART_TEMPLATE: ChartTemplateNode[] = [
  { number: "1000", name: "Tài sản", rootType: "Asset", isGroup: true, children: [
    { number: "1100", name: "Tiền và tương đương tiền", rootType: "Asset", isGroup: true, children: [
      { number: "1110", name: "Tiền mặt", rootType: "Asset", accountType: "Cash" },
      { number: "1120", name: "Tiền gửi ngân hàng", rootType: "Asset", accountType: "Bank" } ] },
    { number: "1300", name: "Phải thu", rootType: "Asset", isGroup: true, children: [
      { number: "1310", name: "Phải thu khách hàng", rootType: "Asset", accountType: "Receivable" } ] },
    { number: "1500", name: "Hàng tồn kho", rootType: "Asset", isGroup: true, children: [
      { number: "1560", name: "Hàng hóa", rootType: "Asset", accountType: "Stock" } ] },
    { number: "2100", name: "Tài sản cố định", rootType: "Asset", isGroup: true, children: [
      { number: "2110", name: "Nguyên giá TSCĐ", rootType: "Asset", accountType: "Fixed Asset" },
      { number: "2140", name: "Hao mòn lũy kế", rootType: "Asset", accountType: "Accumulated Depreciation" } ] } ] },
  { number: "3000", name: "Nợ phải trả", rootType: "Liability", isGroup: true, children: [
    { number: "3310", name: "Phải trả người bán", rootType: "Liability", accountType: "Payable" },
    { number: "3311", name: "Hàng nhận chưa có hóa đơn", rootType: "Liability", accountType: "Stock Received But Not Billed" },
    { number: "3330", name: "Thuế và các khoản phải nộp", rootType: "Liability", accountType: "Tax" },
      { number: "3380", name: "Doanh thu chưa thực hiện", rootType: "Liability", accountType: "Deferred Revenue" } ] },
  { number: "4000", name: "Vốn chủ sở hữu", rootType: "Equity", isGroup: true, children: [
    { number: "4110", name: "Vốn góp", rootType: "Equity" },
    { number: "4210", name: "Lợi nhuận chưa phân phối", rootType: "Equity", accountType: "Retained Earnings" },
    { number: "4990", name: "Số dư đầu kỳ tạm thời", rootType: "Equity", accountType: "Temporary Opening" } ] },
  { number: "5000", name: "Doanh thu", rootType: "Income", isGroup: true, children: [
    { number: "5110", name: "Doanh thu bán hàng", rootType: "Income" },
    { number: "5150", name: "Chênh lệch tỷ giá", rootType: "Income", accountType: "Exchange Gain/Loss" },
    { number: "5210", name: "Chênh lệch làm tròn", rootType: "Income", accountType: "Round Off" },
    { number: "7110", name: "Thu nhập khác (lãi thanh lý TSCĐ)", rootType: "Income", accountType: "Gain on Disposal" } ] },
  { number: "6000", name: "Chi phí", rootType: "Expense", isGroup: true, children: [
    { number: "6320", name: "Giá vốn hàng bán", rootType: "Expense", accountType: "Cost of Goods Sold" },
    { number: "6410", name: "Chi phí bán hàng", rootType: "Expense" },
    { number: "6420", name: "Chi phí quản lý", rootType: "Expense" },
    { number: "6421", name: "Chi phí xóa nợ khó đòi", rootType: "Expense", accountType: "Write Off" },
    { number: "6422", name: "Chênh lệch điều chỉnh kho", rootType: "Expense", accountType: "Stock Adjustment" },
    { number: "6350", name: "Chi phí khấu hao", rootType: "Expense", accountType: "Depreciation Expense" },
    { number: "8110", name: "Chi phí khác (lỗ thanh lý TSCĐ)", rootType: "Expense", accountType: "Loss on Disposal" } ] },
];

export async function applyChartTemplate(client: PoolClient, tenantId: string, companyId: string,
  template: ChartTemplateNode[] = DEFAULT_CHART_TEMPLATE): Promise<{ created: number }> {
  let created = 0;
  const byNumber = new Map<string, AccountRecord>();
  for (const a of await listAccounts(client, tenantId, companyId)) byNumber.set(a.accountNumber, a);
  async function walk(node: ChartTemplateNode, parentId?: string): Promise<void> {
    let account = byNumber.get(node.number);
    if (!account) {
      account = await createAccount(client, tenantId, {
        companyId, accountNumber: node.number, name: node.name, rootType: node.rootType,
        ...(node.accountType ? { accountType: node.accountType } : {}),
        ...(node.isGroup ? { isGroup: true } : {}),
        ...(parentId ? { parentId } : {}),
      });
      byNumber.set(node.number, account); created += 1;
    }
    for (const child of node.children ?? []) await walk(child, account.id);
  }
  for (const node of template) await walk(node);
  const idOf = (n: string) => byNumber.get(n)?.id ?? null;
  await client.query(
    `UPDATE company SET default_receivable_account_id=COALESCE(default_receivable_account_id,$3),
       default_payable_account_id=COALESCE(default_payable_account_id,$4),
       round_off_account_id=COALESCE(round_off_account_id,$5),
       retained_earnings_account_id=COALESCE(retained_earnings_account_id,$6),
       temporary_opening_account_id=COALESCE(temporary_opening_account_id,$7),
       default_income_account_id=COALESCE(default_income_account_id,$8),
       default_expense_account_id=COALESCE(default_expense_account_id,$9),
       default_tax_account_id=COALESCE(default_tax_account_id,$10),
       exchange_gain_loss_account_id=COALESCE(exchange_gain_loss_account_id,$11),
       stock_account_id=COALESCE(stock_account_id,$12),
       cogs_account_id=COALESCE(cogs_account_id,$13),
       srbnb_account_id=COALESCE(srbnb_account_id,$14),
       stock_adjustment_account_id=COALESCE(stock_adjustment_account_id,$15)
     WHERE tenant_id=$1 AND id=$2`,
    [tenantId, companyId, idOf("1310"), idOf("3310"), idOf("5210"), idOf("4210"), idOf("4990"),
     idOf("5110"), idOf("1560"), idOf("3330"), idOf("5150"),
     idOf("1560"), idOf("6320"), idOf("3311"), idOf("6422")]);
  return { created };
}
