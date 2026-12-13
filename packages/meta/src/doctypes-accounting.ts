import type { DocPermission, DocTypeDef } from "./types.js";

function perm(role: string, over: Partial<DocPermission> = {}): DocPermission {
  return { role, permlevel: 0, read: true, write: true, create: true, delete: true,
    submit: true, cancel: true, amend: true, report: true, export: true,
    print: true, share: true, ifOwner: false, ...over };
}
const readOnly = { write: false, create: false, delete: false, submit: false, cancel: false, amend: false };

export const journalEntryAccountDef: DocTypeDef = {
  name: "Journal Entry Account", module: "Accounting", isSubmittable: false, isChild: true,
  namingRule: { kind: "uuid" }, titleField: "account", sortField: "idx",
  searchFields: ["account"], controller: "journal",
  fields: [
    { fieldname: "account", label: "Tài khoản (mã)", fieldtype: "Link", options: "Account", reqd: true, inListView: true },
    { fieldname: "debit", label: "Nợ", fieldtype: "Currency", inListView: true },
    { fieldname: "credit", label: "Có", fieldtype: "Currency", inListView: true },
    { fieldname: "party_type", label: "Loại đối tượng", fieldtype: "Select", options: "\nCustomer\nSupplier\nEmployee" },
    { fieldname: "party", label: "Đối tượng", fieldtype: "Data" },
    { fieldname: "cost_center", label: "Trung tâm chi phí", fieldtype: "Link", options: "Cost Center" },
    { fieldname: "remarks", label: "Diễn giải", fieldtype: "Data" },
    { fieldname: "debit_in_account_currency", label: "Nợ (tiền tệ TK)", fieldtype: "Currency", hidden: true },
    { fieldname: "credit_in_account_currency", label: "Có (tiền tệ TK)", fieldtype: "Currency", hidden: true },
    { fieldname: "dimensions", label: "Chiều phân tích (JSON)", fieldtype: "Code", hidden: true },
  ],
  permissions: [perm("System Manager"), perm("Accountant")],
};

export const journalEntryDef: DocTypeDef = {
  name: "Journal Entry", module: "Accounting", isSubmittable: true,
  namingRule: { kind: "series", pattern: "JE-{YYYY}-{#####}" },
  titleField: "name", sortField: "modified", searchFields: ["name", "company", "remark"],
  controller: "journal",
  fields: [
    { fieldname: "company", label: "Công ty", fieldtype: "Link", options: "Company", reqd: true, inListView: true, inStandardFilter: true },
    { fieldname: "posting_date", label: "Ngày ghi sổ", fieldtype: "Date", reqd: true, inListView: true, inStandardFilter: true },
    { fieldname: "voucher_type", label: "Loại chứng từ", fieldtype: "Select",
      options: "Journal Entry\nOpening Entry\nPeriod Closing Voucher", default: "Journal Entry", inListView: true },
    { fieldname: "multi_currency", label: "Đa tiền tệ", fieldtype: "Check", default: false },
    { fieldname: "currency", label: "Tiền tệ", fieldtype: "Link", options: "Currency", dependsOn: "multi_currency" },
    { fieldname: "exchange_rate", label: "Tỷ giá", fieldtype: "Decimal", dependsOn: "multi_currency" },
    { fieldname: "finance_book", label: "Sổ tài chính", fieldtype: "Data" },
    { fieldname: "remark", label: "Diễn giải", fieldtype: "Text", allowOnSubmit: true },
    { fieldname: "total_debit", label: "Tổng Nợ", fieldtype: "Currency", readOnly: true, inListView: true },
    { fieldname: "total_credit", label: "Tổng Có", fieldtype: "Currency", readOnly: true, inListView: true },
    { fieldname: "accounts", label: "Dòng bút toán", fieldtype: "Table", options: "Journal Entry Account" },
  ],
  permissions: [
    perm("System Manager"),
    perm("Accountant", { delete: false }),
    perm("Sales User", readOnly),
    perm("Stock User", readOnly),
  ],
};

export const accountingDoctypes: DocTypeDef[] = [journalEntryDef, journalEntryAccountDef];
