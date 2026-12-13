import type { DocPermission, DocTypeDef } from "./types.js";

function perm(role: string, over: Partial<DocPermission> = {}): DocPermission {
  return { role, permlevel: 0, read: true, write: true, create: true, delete: true,
    submit: true, cancel: true, amend: true, report: true, export: true,
    print: true, share: true, ifOwner: false, ...over };
}
const readOnly = { write: false, create: false, delete: false, submit: false, cancel: false, amend: false };
const stockPerms = [
  perm("System Manager"), perm("Stock User", { delete: false }),
  perm("Accountant", readOnly), perm("Sales User", readOnly),
];

/** Dòng hàng kho dùng chung Stock Entry/PR/DN/Reconciliation/Material Request. */
export const stockEntryDetailDef: DocTypeDef = {
  name: "Stock Entry Detail", module: "Stock", isSubmittable: false, isChild: true,
  namingRule: { kind: "uuid" }, titleField: "item_code", sortField: "idx",
  searchFields: ["item_code"], controller: "stock",
  fields: [
    { fieldname: "item_code", label: "Mã hàng", fieldtype: "Link", options: "Item", reqd: true, inListView: true },
    { fieldname: "item_name", label: "Tên hàng", fieldtype: "Data", inListView: true },
    { fieldname: "qty", label: "Số lượng", fieldtype: "Decimal", reqd: true, inListView: true },
    { fieldname: "uom", label: "Đơn vị", fieldtype: "Link", options: "UOM", inListView: true },
    { fieldname: "basic_rate", label: "Đơn giá nhập", fieldtype: "Currency", inListView: true },
    { fieldname: "source_warehouse", label: "Kho xuất", fieldtype: "Link", options: "Warehouse", inListView: true },
    { fieldname: "target_warehouse", label: "Kho nhập", fieldtype: "Link", options: "Warehouse", inListView: true },
    { fieldname: "expense_account", label: "TK đối ứng", fieldtype: "Link", options: "Account" },
    { fieldname: "batch_no", label: "Số lô", fieldtype: "Data", inListView: true },
    { fieldname: "serial_no", label: "Số serial", fieldtype: "Text" },
    { fieldname: "is_finished_item", label: "Thành phẩm", fieldtype: "Check" },
    { fieldname: "valuation_rate", label: "Giá vốn đơn vị", fieldtype: "Currency", readOnly: true, inListView: true },
    { fieldname: "amount", label: "Giá trị", fieldtype: "Currency", readOnly: true, inListView: true },
  ],
  permissions: stockPerms,
};

export const stockEntryDef: DocTypeDef = {
  name: "Stock Entry", module: "Stock", isSubmittable: true,
  namingRule: { kind: "series", pattern: "STE-{YYYY}-{#####}" },
  titleField: "name", sortField: "modified",
  searchFields: ["name", "company", "stock_entry_type"], controller: "stock",
  fields: [
    { fieldname: "stock_entry_type", label: "Loại phiếu kho", fieldtype: "Select", reqd: true,
      options: "Material Receipt\nMaterial Issue\nMaterial Transfer\nManufacture",
      default: "Material Receipt", inListView: true, inStandardFilter: true },
    { fieldname: "company", label: "Công ty", fieldtype: "Link", options: "Company", reqd: true,
      inListView: true, inStandardFilter: true },
    { fieldname: "posting_date", label: "Ngày ghi sổ", fieldtype: "Date", reqd: true,
      inListView: true, inStandardFilter: true },
    { fieldname: "posting_time", label: "Giờ ghi sổ", fieldtype: "Data", default: "12:00" },
    { fieldname: "from_warehouse", label: "Kho xuất mặc định", fieldtype: "Link", options: "Warehouse" },
    { fieldname: "to_warehouse", label: "Kho nhập mặc định", fieldtype: "Link", options: "Warehouse" },
    { fieldname: "status", label: "Trạng thái", fieldtype: "Data", readOnly: true,
      allowOnSubmit: true, inListView: true },
    { fieldname: "total_amount", label: "Tổng giá trị", fieldtype: "Currency", readOnly: true,
      allowOnSubmit: true, inListView: true },
    { fieldname: "remarks", label: "Diễn giải", fieldtype: "Text", allowOnSubmit: true },
    { fieldname: "items", label: "Dòng hàng", fieldtype: "Table", options: "Stock Entry Detail" },
  ],
  permissions: stockPerms,
};

export const stockDoctypes: DocTypeDef[] = [stockEntryDef, stockEntryDetailDef];
