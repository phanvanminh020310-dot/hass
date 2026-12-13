import type { DocField, DocPermission, DocTypeDef } from "./types.js";

function perm(role: string, over: Partial<DocPermission> = {}): DocPermission {
  return { role, permlevel: 0, read: true, write: true, create: true, delete: true,
    submit: true, cancel: true, amend: true, report: true, export: true,
    print: true, share: true, ifOwner: false, ...over };
}
const readOnly = { write: false, create: false, delete: false, submit: false, cancel: false, amend: false };
const salesPerms = [
  perm("System Manager"), perm("Sales User", { delete: false }),
  perm("Accountant", readOnly), perm("Stock User", readOnly),
];
const buyingPerms = [
  perm("System Manager"), perm("Stock User", { delete: false }),
  perm("Accountant", readOnly), perm("Sales User", readOnly),
];

/** Dòng hàng mua/bán dùng chung Quotation/SO/RFQ/SQ/PO (§4.10 source refs). */
export const tradingItemDef: DocTypeDef = {
  name: "Trading Item", module: "Selling", isSubmittable: false, isChild: true,
  namingRule: { kind: "uuid" }, titleField: "item_code", sortField: "idx",
  searchFields: ["item_code"], controller: "trading",
  fields: [
    { fieldname: "item_code", label: "Mã hàng", fieldtype: "Link", options: "Item", reqd: true, inListView: true },
    { fieldname: "item_name", label: "Tên hàng", fieldtype: "Data", inListView: true },
    { fieldname: "qty", label: "Số lượng", fieldtype: "Decimal", reqd: true, inListView: true },
    { fieldname: "uom", label: "Đơn vị", fieldtype: "Link", options: "UOM", inListView: true },
    { fieldname: "rate", label: "Đơn giá", fieldtype: "Currency", inListView: true },
    { fieldname: "amount", label: "Thành tiền", fieldtype: "Currency", readOnly: true, inListView: true },
    { fieldname: "warehouse", label: "Kho", fieldtype: "Link", options: "Warehouse", inListView: true },
    { fieldname: "delivery_date", label: "Ngày giao/nhận dự kiến", fieldtype: "Date", inListView: true },
    { fieldname: "delivered_by_supplier", label: "Giao thẳng (dropship)", fieldtype: "Check" },
    { fieldname: "supplier", label: "NCC giao thẳng", fieldtype: "Link", options: "Supplier" },
    { fieldname: "ordered_qty", label: "Đã đặt", fieldtype: "Decimal", readOnly: true, inListView: true },
    { fieldname: "delivered_qty", label: "Đã giao", fieldtype: "Decimal", readOnly: true, inListView: true },
    { fieldname: "received_qty", label: "Đã nhận", fieldtype: "Decimal", readOnly: true, inListView: true },
    { fieldname: "billed_qty", label: "Đã xuất hóa đơn", fieldtype: "Decimal", readOnly: true, inListView: true },
    { fieldname: "source_doctype", label: "Chứng từ nguồn (loại)", fieldtype: "Data", readOnly: true },
    { fieldname: "source_name", label: "Chứng từ nguồn (số)", fieldtype: "Data", readOnly: true },
    { fieldname: "source_id", label: "ID nguồn", fieldtype: "Data", readOnly: true, hidden: true },
    { fieldname: "source_line_id", label: "ID dòng nguồn", fieldtype: "Data", readOnly: true, hidden: true },
    { fieldname: "sales_order_id", label: "ID đơn bán gốc", fieldtype: "Data", readOnly: true, hidden: true },
    { fieldname: "sales_order_line_id", label: "ID dòng đơn bán gốc", fieldtype: "Data", readOnly: true, hidden: true },
    { fieldname: "purchase_order_id", label: "ID đơn mua gốc", fieldtype: "Data", readOnly: true, hidden: true },
    { fieldname: "purchase_order_line_id", label: "ID dòng đơn mua gốc", fieldtype: "Data", readOnly: true, hidden: true },
  ],
  permissions: salesPerms,
};

const header = (
  partyField: string, partyLabel: string, partyOptions: string,
  extra: DocField[] = [],
): DocField[] => [
  { fieldname: "company", label: "Công ty", fieldtype: "Link", options: "Company", reqd: true, inListView: true, inStandardFilter: true },
  { fieldname: partyField, label: partyLabel, fieldtype: "Link", options: partyOptions, reqd: true, inListView: true, inStandardFilter: true },
  { fieldname: "posting_date", label: "Ngày chứng từ", fieldtype: "Date", reqd: true, inListView: true, inStandardFilter: true },
  { fieldname: "warehouse", label: "Kho mặc định", fieldtype: "Link", options: "Warehouse", inListView: true },
  { fieldname: "currency", label: "Tiền tệ", fieldtype: "Link", options: "Currency", default: "VND" },
  { fieldname: "status", label: "Trạng thái", fieldtype: "Data", readOnly: true, allowOnSubmit: true, inListView: true, inStandardFilter: true },
  ...extra,
  { fieldname: "total_amount", label: "Tổng tiền hàng", fieldtype: "Currency", readOnly: true, allowOnSubmit: true, inListView: true },
  { fieldname: "grand_total", label: "Tổng cộng (gồm thuế)", fieldtype: "Currency", readOnly: true, allowOnSubmit: true, inListView: true },
  { fieldname: "remarks", label: "Diễn giải", fieldtype: "Text", allowOnSubmit: true },
  { fieldname: "items", label: "Dòng hàng", fieldtype: "Table", options: "Trading Item" },
  { fieldname: "taxes", label: "Dòng thuế", fieldtype: "Table", options: "Sales Taxes and Charges" },
];

const per = (fieldname: string, label: string): DocField => ({
  fieldname, label, fieldtype: "Percent", readOnly: true, allowOnSubmit: true, inListView: true,
});

export const quotationDef: DocTypeDef = {
  name: "Quotation", module: "Selling", isSubmittable: true,
  namingRule: { kind: "series", pattern: "QTN-{YYYY}-{#####}" },
  titleField: "name", sortField: "modified",
  searchFields: ["name", "customer", "company"], controller: "trading",
  fields: header("customer", "Khách hàng", "Customer", [
    { fieldname: "valid_till", label: "Hiệu lực đến", fieldtype: "Date", inListView: true },
    { fieldname: "opportunity", label: "Cơ hội bán hàng", fieldtype: "Data" },
    per("per_ordered", "% đã đặt hàng"),
  ]),
  permissions: salesPerms,
};

export const salesOrderDef: DocTypeDef = {
  name: "Sales Order", module: "Selling", isSubmittable: true,
  namingRule: { kind: "series", pattern: "SO-{YYYY}-{#####}" },
  titleField: "name", sortField: "modified",
  searchFields: ["name", "customer", "company"], controller: "trading",
  fields: header("customer", "Khách hàng", "Customer", [
    { fieldname: "delivery_date", label: "Ngày giao dự kiến", fieldtype: "Date", inListView: true },
    per("per_delivered", "% đã giao"),
    per("per_billed", "% đã xuất hóa đơn"),
    { fieldname: "credit_warning", label: "Cảnh báo hạn mức tín dụng", fieldtype: "Data", readOnly: true, allowOnSubmit: true },
    { fieldname: "stock_warning", label: "Cảnh báo tồn khả dụng", fieldtype: "Data", readOnly: true, allowOnSubmit: true },
  ]),
  permissions: salesPerms,
};

export const rfqSupplierDef: DocTypeDef = {
  name: "RFQ Supplier", module: "Buying", isSubmittable: false, isChild: true,
  namingRule: { kind: "uuid" }, titleField: "supplier", sortField: "idx",
  searchFields: ["supplier"], controller: "trading",
  fields: [
    { fieldname: "supplier", label: "Nhà cung cấp", fieldtype: "Link", options: "Supplier", reqd: true, inListView: true },
    { fieldname: "quote_status", label: "Trạng thái báo giá", fieldtype: "Select",
      options: "Chờ báo giá\nĐã báo giá", default: "Chờ báo giá", readOnly: true, inListView: true },
  ],
  permissions: buyingPerms,
};

export const requestForQuotationDef: DocTypeDef = {
  name: "Request for Quotation", module: "Buying", isSubmittable: true,
  namingRule: { kind: "series", pattern: "RFQ-{YYYY}-{#####}" },
  titleField: "name", sortField: "modified",
  searchFields: ["name", "company"], controller: "trading",
  fields: [
    { fieldname: "company", label: "Công ty", fieldtype: "Link", options: "Company", reqd: true, inListView: true, inStandardFilter: true },
    { fieldname: "posting_date", label: "Ngày yêu cầu", fieldtype: "Date", reqd: true, inListView: true },
    { fieldname: "schedule_date", label: "Ngày cần hàng", fieldtype: "Date", inListView: true },
    { fieldname: "warehouse", label: "Kho nhận", fieldtype: "Link", options: "Warehouse" },
    { fieldname: "status", label: "Trạng thái", fieldtype: "Data", readOnly: true, allowOnSubmit: true, inListView: true },
    per("per_ordered", "% đã có báo giá"),
    { fieldname: "remarks", label: "Diễn giải", fieldtype: "Text", allowOnSubmit: true },
    { fieldname: "suppliers", label: "Nhà cung cấp mời báo giá", fieldtype: "Table", options: "RFQ Supplier" },
    { fieldname: "items", label: "Dòng hàng", fieldtype: "Table", options: "Trading Item" },
  ],
  permissions: buyingPerms,
};

export const supplierQuotationDef: DocTypeDef = {
  name: "Supplier Quotation", module: "Buying", isSubmittable: true,
  namingRule: { kind: "series", pattern: "SQ-{YYYY}-{#####}" },
  titleField: "name", sortField: "modified",
  searchFields: ["name", "supplier", "company"], controller: "trading",
  fields: header("supplier", "Nhà cung cấp", "Supplier", [
    { fieldname: "valid_till", label: "Hiệu lực đến", fieldtype: "Date", inListView: true },
    per("per_ordered", "% đã đặt hàng"),
  ]),
  permissions: buyingPerms,
};

export const purchaseOrderDef: DocTypeDef = {
  name: "Purchase Order", module: "Buying", isSubmittable: true,
  namingRule: { kind: "series", pattern: "PO-{YYYY}-{#####}" },
  titleField: "name", sortField: "modified",
  searchFields: ["name", "supplier", "company"], controller: "trading",
  fields: header("supplier", "Nhà cung cấp", "Supplier", [
    { fieldname: "schedule_date", label: "Ngày nhận dự kiến", fieldtype: "Date", inListView: true },
    per("per_received", "% đã nhận hàng"),
    per("per_billed", "% đã nhận hóa đơn"),
    { fieldname: "approval_status", label: "Trạng thái phê duyệt", fieldtype: "Data", readOnly: true, allowOnSubmit: true, inListView: true },
    { fieldname: "approved_by", label: "Người duyệt", fieldtype: "Data", readOnly: true, allowOnSubmit: true },
  ]),
  permissions: buyingPerms,
};

export const tradingDoctypes: DocTypeDef[] = [
  quotationDef, salesOrderDef, requestForQuotationDef, rfqSupplierDef,
  supplierQuotationDef, purchaseOrderDef, tradingItemDef,
];
