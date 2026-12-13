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
    { fieldname: "expiry_date", label: "Hạn dùng lô", fieldtype: "Date" },
    { fieldname: "quality_inspection", label: "Phiếu kiểm tra chất lượng", fieldtype: "Data" },
    { fieldname: "is_finished_item", label: "Thành phẩm", fieldtype: "Check" },
    { fieldname: "valuation_rate", label: "Giá vốn đơn vị", fieldtype: "Currency", readOnly: true, inListView: true },
    { fieldname: "amount", label: "Giá trị", fieldtype: "Currency", readOnly: true, inListView: true },

    { fieldname: "source_doctype", label: "Chứng từ nguồn (loại)", fieldtype: "Data", readOnly: true },
    { fieldname: "source_name", label: "Chứng từ nguồn (số)", fieldtype: "Data", readOnly: true },
    { fieldname: "source_id", label: "ID nguồn", fieldtype: "Data", readOnly: true, hidden: true },
    { fieldname: "source_line_id", label: "ID dòng nguồn", fieldtype: "Data", readOnly: true, hidden: true },
    { fieldname: "sales_order_id", label: "ID đơn bán gốc", fieldtype: "Data", readOnly: true, hidden: true },
    { fieldname: "sales_order_line_id", label: "ID dòng đơn bán gốc", fieldtype: "Data", readOnly: true, hidden: true },
    { fieldname: "purchase_order_id", label: "ID đơn mua gốc", fieldtype: "Data", readOnly: true, hidden: true },
    { fieldname: "purchase_order_line_id", label: "ID dòng đơn mua gốc", fieldtype: "Data", readOnly: true, hidden: true },
    { fieldname: "delivered_by_supplier", label: "Giao thẳng (dropship)", fieldtype: "Check" },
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
    { fieldname: "add_to_transit", label: "Chuyển qua kho vận chuyển (in-transit)", fieldtype: "Check" },
    { fieldname: "transit_warehouse", label: "Kho đang vận chuyển", fieldtype: "Link", options: "Warehouse" },
    { fieldname: "status", label: "Trạng thái", fieldtype: "Data", readOnly: true,
      allowOnSubmit: true, inListView: true },
    { fieldname: "total_amount", label: "Tổng giá trị", fieldtype: "Currency", readOnly: true,
      allowOnSubmit: true, inListView: true },
    { fieldname: "remarks", label: "Diễn giải", fieldtype: "Text", allowOnSubmit: true },
    { fieldname: "items", label: "Dòng hàng", fieldtype: "Table", options: "Stock Entry Detail" },
  ],
  permissions: stockPerms,
};



const receiptDeliveryFields = (partyField: string, partyLabel: string, partyOptions: string) => [
  { fieldname: "company", label: "Công ty", fieldtype: "Link" as const, options: "Company", reqd: true, inListView: true, inStandardFilter: true },
  { fieldname: partyField, label: partyLabel, fieldtype: "Link" as const, options: partyOptions, reqd: true, inListView: true, inStandardFilter: true },
  { fieldname: "posting_date", label: "Ngày ghi sổ", fieldtype: "Date" as const, reqd: true, inListView: true, inStandardFilter: true },
  { fieldname: "posting_time", label: "Giờ ghi sổ", fieldtype: "Data" as const, default: "12:00" },
  { fieldname: "warehouse", label: "Kho", fieldtype: "Link" as const, options: "Warehouse", inListView: true },
  { fieldname: "status", label: "Trạng thái", fieldtype: "Data" as const, readOnly: true, allowOnSubmit: true, inListView: true },
  { fieldname: "total_amount", label: "Tổng giá trị", fieldtype: "Currency" as const, readOnly: true, allowOnSubmit: true, inListView: true },
  { fieldname: "per_billed", label: "% đã xuất hóa đơn", fieldtype: "Percent" as const, readOnly: true, allowOnSubmit: true, inListView: true },
  { fieldname: "remarks", label: "Diễn giải", fieldtype: "Text" as const, allowOnSubmit: true },
  { fieldname: "items", label: "Dòng hàng", fieldtype: "Table" as const, options: "Stock Entry Detail" },
  { fieldname: "taxes", label: "Dòng thuế (kế thừa đơn hàng)", fieldtype: "Table" as const, options: "Sales Taxes and Charges" },
];

export const purchaseReceiptDef: DocTypeDef = {
  name: "Purchase Receipt", module: "Stock", isSubmittable: true,
  namingRule: { kind: "series", pattern: "PREC-{YYYY}-{#####}" },
  titleField: "name", sortField: "modified",
  searchFields: ["name", "supplier", "company"], controller: "stock",
  fields: receiptDeliveryFields("supplier", "Nhà cung cấp", "Supplier"),
  permissions: stockPerms,
};

export const deliveryNoteDef: DocTypeDef = {
  name: "Delivery Note", module: "Stock", isSubmittable: true,
  namingRule: { kind: "series", pattern: "DN-{YYYY}-{#####}" },
  titleField: "name", sortField: "modified",
  searchFields: ["name", "customer", "company"], controller: "stock",
  fields: receiptDeliveryFields("customer", "Khách hàng", "Customer"),
  permissions: stockPerms,
};

export const stockReconciliationDef: DocTypeDef = {
  name: "Stock Reconciliation", module: "Stock", isSubmittable: true,
  namingRule: { kind: "series", pattern: "SREC-{YYYY}-{#####}" },
  titleField: "name", sortField: "modified",
  searchFields: ["name", "company"], controller: "stock",
  fields: [
    { fieldname: "company", label: "Công ty", fieldtype: "Link", options: "Company", reqd: true, inListView: true, inStandardFilter: true },
    { fieldname: "posting_date", label: "Ngày kiểm kê", fieldtype: "Date", reqd: true, inListView: true, inStandardFilter: true },
    { fieldname: "posting_time", label: "Giờ ghi sổ", fieldtype: "Data", default: "12:00" },
    { fieldname: "warehouse", label: "Kho", fieldtype: "Link", options: "Warehouse", inListView: true },
    { fieldname: "expense_account", label: "TK điều chỉnh", fieldtype: "Link", options: "Account" },
    { fieldname: "status", label: "Trạng thái", fieldtype: "Data", readOnly: true, allowOnSubmit: true, inListView: true },
    { fieldname: "total_amount", label: "Tổng giá trị điều chỉnh", fieldtype: "Currency", readOnly: true, allowOnSubmit: true, inListView: true },
    { fieldname: "remarks", label: "Diễn giải", fieldtype: "Text", allowOnSubmit: true },
    { fieldname: "items", label: "Dòng kiểm kê (qty = số đếm)", fieldtype: "Table", options: "Stock Entry Detail" },
  ],
  permissions: stockPerms,
};

export const materialRequestDef: DocTypeDef = {
  name: "Material Request", module: "Stock", isSubmittable: true,
  namingRule: { kind: "series", pattern: "MR-{YYYY}-{#####}" },
  titleField: "name", sortField: "modified",
  searchFields: ["name", "company", "material_request_type"], controller: "stock",
  fields: [
    { fieldname: "material_request_type", label: "Loại yêu cầu", fieldtype: "Select", reqd: true,
      options: "Purchase\nMaterial Transfer\nManufacture", default: "Purchase",
      inListView: true, inStandardFilter: true },
    { fieldname: "company", label: "Công ty", fieldtype: "Link", options: "Company", reqd: true, inListView: true, inStandardFilter: true },
    { fieldname: "posting_date", label: "Ngày yêu cầu", fieldtype: "Date", reqd: true, inListView: true },
    { fieldname: "schedule_date", label: "Ngày cần hàng", fieldtype: "Date", inListView: true },
    { fieldname: "warehouse", label: "Kho nhận", fieldtype: "Link", options: "Warehouse", inListView: true },
    { fieldname: "status", label: "Trạng thái", fieldtype: "Data", readOnly: true, allowOnSubmit: true, inListView: true },
    { fieldname: "remarks", label: "Diễn giải", fieldtype: "Text", allowOnSubmit: true },
    { fieldname: "items", label: "Dòng hàng", fieldtype: "Table", options: "Stock Entry Detail" },
  ],
  permissions: stockPerms,
};

export const landedCostChargeDef: DocTypeDef = {
  name: "Landed Cost Charge", module: "Stock", isSubmittable: false, isChild: true,
  namingRule: { kind: "uuid" }, titleField: "description", sortField: "idx",
  searchFields: ["description"], controller: "stock",
  fields: [
    { fieldname: "description", label: "Mô tả chi phí", fieldtype: "Data", reqd: true, inListView: true },
    { fieldname: "amount", label: "Số tiền", fieldtype: "Currency", reqd: true, inListView: true },
    { fieldname: "expense_account", label: "TK chi phí", fieldtype: "Link", options: "Account", inListView: true },
  ],
  permissions: stockPerms,
};

export const landedCostVoucherDef: DocTypeDef = {
  name: "Landed Cost Voucher", module: "Stock", isSubmittable: true,
  namingRule: { kind: "series", pattern: "LCV-{YYYY}-{#####}" },
  titleField: "name", sortField: "modified",
  searchFields: ["name", "company", "purchase_receipt"], controller: "stock",
  fields: [
    { fieldname: "company", label: "Công ty", fieldtype: "Link", options: "Company", reqd: true, inListView: true },
    { fieldname: "posting_date", label: "Ngày ghi sổ", fieldtype: "Date", reqd: true, inListView: true },
    { fieldname: "purchase_receipt", label: "Phiếu nhập mua", fieldtype: "Data", reqd: true, inListView: true },
    { fieldname: "expense_account", label: "TK chi phí mặc định", fieldtype: "Link", options: "Account", inListView: true },
    { fieldname: "distribution_basis", label: "Cơ sở phân bổ", fieldtype: "Select",
      options: "Amount\nQty", default: "Amount", inListView: true },
    { fieldname: "status", label: "Trạng thái", fieldtype: "Data", readOnly: true, allowOnSubmit: true, inListView: true },
    { fieldname: "total_charges", label: "Tổng chi phí", fieldtype: "Currency", readOnly: true, allowOnSubmit: true, inListView: true },
    { fieldname: "remarks", label: "Diễn giải", fieldtype: "Text", allowOnSubmit: true },
    { fieldname: "charges", label: "Dòng chi phí", fieldtype: "Table", options: "Landed Cost Charge" },
  ],
  permissions: stockPerms,
};

export const qualityInspectionDef: DocTypeDef = {
  name: "Quality Inspection", module: "Stock", isSubmittable: true,
  namingRule: { kind: "series", pattern: "QI-{YYYY}-{#####}" },
  titleField: "name", sortField: "modified",
  searchFields: ["name", "company", "item_code", "status"], controller: "stock",
  fields: [
    { fieldname: "company", label: "Công ty", fieldtype: "Link", options: "Company", reqd: true, inListView: true },
    { fieldname: "item_code", label: "Mặt hàng", fieldtype: "Link", options: "Item", reqd: true, inListView: true },
    { fieldname: "inspection_type", label: "Loại kiểm tra", fieldtype: "Select",
      options: "Incoming\nOutgoing\nIn Process", default: "Incoming", inListView: true },
    { fieldname: "status", label: "Kết quả", fieldtype: "Select",
      options: "Accepted\nRejected", inListView: true },
    { fieldname: "report_date", label: "Ngày kiểm tra", fieldtype: "Date", inListView: true },
    { fieldname: "sample_size", label: "Số mẫu kiểm tra", fieldtype: "Int" },
    { fieldname: "reference_type", label: "Chứng từ gốc (loại)", fieldtype: "Data" },
    { fieldname: "reference_name", label: "Chứng từ gốc (số)", fieldtype: "Data" },
    { fieldname: "inspected_by", label: "Người kiểm tra", fieldtype: "Data" },
    { fieldname: "remarks", label: "Nhận xét", fieldtype: "Text", allowOnSubmit: true },
  ],
  permissions: stockPerms,
};

export const stockDoctypes: DocTypeDef[] = [
  stockEntryDef, stockEntryDetailDef, purchaseReceiptDef, deliveryNoteDef,
  stockReconciliationDef, materialRequestDef, landedCostVoucherDef,
  landedCostChargeDef, qualityInspectionDef,
];
