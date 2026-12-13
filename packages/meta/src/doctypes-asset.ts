import type { DocPermission, DocTypeDef } from "./types.js";

function perm(role: string, over: Partial<DocPermission> = {}): DocPermission {
  return { role, permlevel: 0, read: true, write: true, create: true, delete: true,
    submit: true, cancel: true, amend: true, report: true, export: true,
    print: true, share: true, ifOwner: false, ...over };
}
const readOnly = { write: false, create: false, delete: false, submit: false, cancel: false, amend: false };
export const assetPerms = [
  perm("System Manager"), perm("Accountant", { delete: false }),
  perm("Stock User", readOnly), perm("Sales User", readOnly),
];

export const assetCategoryDef: DocTypeDef = {
  name: "Asset Category", module: "Assets", isSubmittable: true,
  namingRule: { kind: "field", field: "category_name" },
  titleField: "category_name", sortField: "modified",
  searchFields: ["category_name"], controller: "asset",
  fields: [
    { fieldname: "category_name", label: "Tên nhóm tài sản", fieldtype: "Data", reqd: true, unique: true, inListView: true },
    { fieldname: "fixed_asset_account", label: "TK nguyên giá", fieldtype: "Link", options: "Account", default: "2110", inListView: true },
    { fieldname: "accumulated_depreciation_account", label: "TK hao mòn lũy kế", fieldtype: "Link", options: "Account", default: "2140", inListView: true },
    { fieldname: "depreciation_expense_account", label: "TK chi phí khấu hao", fieldtype: "Link", options: "Account", default: "6350", inListView: true },
    { fieldname: "useful_life_months", label: "Thời gian sử dụng (tháng)", fieldtype: "Int", reqd: true, inListView: true },
    { fieldname: "depreciation_method", label: "Phương pháp khấu hao", fieldtype: "Select",
      options: "STRAIGHT_LINE\nDECLINING_BALANCE", default: "STRAIGHT_LINE", inListView: true },
    { fieldname: "depreciation_rate", label: "Tỷ lệ khấu hao %/kỳ", fieldtype: "Percent" },
    { fieldname: "salvage_percent", label: "Giá trị thanh lý ước tính %", fieldtype: "Percent" },
  ],
  permissions: assetPerms,
};

export const assetDef: DocTypeDef = {
  name: "Asset", module: "Assets", isSubmittable: true,
  namingRule: { kind: "series", pattern: "AST-{YYYY}-{#####}" },
  titleField: "asset_name", sortField: "modified",
  searchFields: ["name", "asset_name", "asset_category", "custodian"], controller: "asset",
  fields: [
    { fieldname: "asset_name", label: "Tên tài sản", fieldtype: "Data", reqd: true, inListView: true },
    { fieldname: "company", label: "Công ty", fieldtype: "Link", options: "Company", reqd: true, inListView: true, inStandardFilter: true },
    { fieldname: "asset_category", label: "Nhóm tài sản", fieldtype: "Link", options: "Asset Category", reqd: true, inListView: true, inStandardFilter: true },
    { fieldname: "status", label: "Trạng thái", fieldtype: "Select",
      options: "Nháp\nĐang sử dụng\nĐã thanh lý\nĐã hủy", default: "Nháp",
      readOnly: true, allowOnSubmit: true, inListView: true, inStandardFilter: true },
    { fieldname: "supplier", label: "Nhà cung cấp", fieldtype: "Link", options: "Supplier", inListView: true },
    { fieldname: "purchase_invoice", label: "Hóa đơn mua", fieldtype: "Link", options: "Purchase Invoice", inListView: true },
    { fieldname: "purchase_date", label: "Ngày mua", fieldtype: "Date", reqd: true, inListView: true },
    { fieldname: "available_for_use_date", label: "Ngày đưa vào sử dụng", fieldtype: "Date", reqd: true, inListView: true },
    { fieldname: "gross_purchase_amount", label: "Nguyên giá", fieldtype: "Currency", reqd: true, inListView: true },
    { fieldname: "salvage_value", label: "Giá trị thanh lý ước tính", fieldtype: "Currency", default: "0", inListView: true },
    { fieldname: "useful_life_months", label: "Thời gian sử dụng (tháng)", fieldtype: "Int", inListView: true },
    { fieldname: "depreciation_method", label: "Phương pháp khấu hao", fieldtype: "Select",
      options: "STRAIGHT_LINE\nDECLINING_BALANCE", default: "STRAIGHT_LINE", inListView: true },
    { fieldname: "depreciation_rate", label: "Tỷ lệ khấu hao %/kỳ", fieldtype: "Percent" },
    { fieldname: "depreciation_period_months", label: "Kỳ khấu hao (tháng)", fieldtype: "Int", default: 1 },
    { fieldname: "opening_accumulated_depreciation", label: "Hao mòn lũy kế đầu kỳ", fieldtype: "Currency", default: "0" },
    { fieldname: "accumulated_depreciation", label: "Hao mòn lũy kế", fieldtype: "Currency", readOnly: true, allowOnSubmit: true, inListView: true },
    { fieldname: "net_book_value", label: "Giá trị còn lại", fieldtype: "Currency", readOnly: true, allowOnSubmit: true, inListView: true },
    { fieldname: "location", label: "Vị trí/Chi nhánh", fieldtype: "Link", options: "Site", allowOnSubmit: true, inListView: true, inStandardFilter: true },
    { fieldname: "custodian", label: "Người giữ", fieldtype: "Data", allowOnSubmit: true, inListView: true },
    { fieldname: "cost_center", label: "Trung tâm chi phí khấu hao", fieldtype: "Link", options: "Cost Center", allowOnSubmit: true, inListView: true },
    { fieldname: "barcode", label: "Mã vạch/QR", fieldtype: "Data", inListView: true },
    { fieldname: "serial_no", label: "Số serial", fieldtype: "Data" },
    { fieldname: "insurance_policy", label: "Số hợp đồng bảo hiểm", fieldtype: "Data" },
    { fieldname: "insurance_expiry", label: "Hạn bảo hiểm", fieldtype: "Date" },
    { fieldname: "warranty_expiry", label: "Hạn bảo hành", fieldtype: "Date" },
    { fieldname: "remarks", label: "Ghi chú", fieldtype: "Text", allowOnSubmit: true },
  ],
  permissions: assetPerms,
};


export const assetMovementDef: DocTypeDef = {
  name: "Asset Movement", module: "Assets", isSubmittable: true,
  namingRule: { kind: "series", pattern: "AMOV-{YYYY}-{#####}" },
  titleField: "asset", sortField: "modified",
  searchFields: ["name", "asset", "to_location", "to_custodian"], controller: "asset",
  fields: [
    { fieldname: "asset", label: "Tài sản", fieldtype: "Link", options: "Asset", reqd: true, inListView: true },
    { fieldname: "company", label: "Công ty", fieldtype: "Link", options: "Company", reqd: true, inListView: true },
    { fieldname: "movement_date", label: "Ngày điều chuyển", fieldtype: "Date", reqd: true, inListView: true },
    { fieldname: "from_location", label: "Từ vị trí", fieldtype: "Data", readOnly: true, allowOnSubmit: true, inListView: true },
    { fieldname: "to_location", label: "Đến vị trí/Chi nhánh", fieldtype: "Link", options: "Site", inListView: true },
    { fieldname: "from_custodian", label: "Người giữ cũ", fieldtype: "Data", readOnly: true, allowOnSubmit: true },
    { fieldname: "to_custodian", label: "Người giữ mới", fieldtype: "Data", inListView: true },
    { fieldname: "purpose", label: "Mục đích", fieldtype: "Text" },
  ],
  permissions: assetPerms,
};


const assetLink = { fieldname: "asset", label: "Tài sản", fieldtype: "Link" as const, options: "Asset", reqd: true, inListView: true };
const companyLink = { fieldname: "company", label: "Công ty", fieldtype: "Link" as const, options: "Company", reqd: true, inListView: true };

export const assetMaintenanceDef: DocTypeDef = {
  name: "Asset Maintenance", module: "Assets", isSubmittable: true,
  namingRule: { kind: "series", pattern: "AMNT-{YYYY}-{#####}" },
  titleField: "asset", sortField: "modified",
  searchFields: ["name", "asset", "maintenance_type"], controller: "asset",
  fields: [
    assetLink, companyLink,
    { fieldname: "maintenance_date", label: "Ngày bảo trì", fieldtype: "Date", reqd: true, inListView: true },
    { fieldname: "maintenance_type", label: "Loại bảo trì", fieldtype: "Select",
      options: "Bảo trì định kỳ\nKiểm tra\nHiệu chuẩn", default: "Bảo trì định kỳ", inListView: true },
    { fieldname: "next_due_date", label: "Ngày bảo trì tiếp theo", fieldtype: "Date", inListView: true },
    { fieldname: "cost", label: "Chi phí", fieldtype: "Currency", default: "0", inListView: true },
    { fieldname: "status", label: "Trạng thái", fieldtype: "Select",
      options: "Đã lên lịch\nHoàn thành\nQuá hạn", default: "Hoàn thành",
      allowOnSubmit: true, inListView: true },
    { fieldname: "description", label: "Nội dung", fieldtype: "Text" },
  ],
  permissions: assetPerms,
};

export const assetRepairDef: DocTypeDef = {
  name: "Asset Repair", module: "Assets", isSubmittable: true,
  namingRule: { kind: "series", pattern: "AREP-{YYYY}-{#####}" },
  titleField: "asset", sortField: "modified",
  searchFields: ["name", "asset"], controller: "asset",
  fields: [
    assetLink, companyLink,
    { fieldname: "repair_date", label: "Ngày sửa chữa", fieldtype: "Date", reqd: true, inListView: true },
    { fieldname: "cost", label: "Chi phí sửa chữa", fieldtype: "Currency", reqd: true, inListView: true },
    { fieldname: "capitalize", label: "Vốn hóa vào nguyên giá", fieldtype: "Check", inListView: true },
    { fieldname: "payment_account", label: "TK thanh toán/phải trả", fieldtype: "Link", options: "Account", default: "3310" },
    { fieldname: "expense_account", label: "TK chi phí (không vốn hóa)", fieldtype: "Link", options: "Account", default: "6420" },
    { fieldname: "supplier", label: "Nhà cung cấp sửa chữa", fieldtype: "Link", options: "Supplier" },
    { fieldname: "description", label: "Nội dung sửa chữa", fieldtype: "Text" },
  ],
  permissions: assetPerms,
};

export const assetValueAdjustmentDef: DocTypeDef = {
  name: "Asset Value Adjustment", module: "Assets", isSubmittable: true,
  namingRule: { kind: "series", pattern: "AVAD-{YYYY}-{#####}" },
  titleField: "asset", sortField: "modified",
  searchFields: ["name", "asset"], controller: "asset",
  fields: [
    assetLink, companyLink,
    { fieldname: "adjustment_date", label: "Ngày điều chỉnh", fieldtype: "Date", reqd: true, inListView: true },
    { fieldname: "adjustment_amount", label: "Số tiền điều chỉnh (+ tăng / - giảm)", fieldtype: "Currency", reqd: true, inListView: true },
    { fieldname: "counter_account", label: "TK đối ứng", fieldtype: "Link", options: "Account", default: "4210" },
    { fieldname: "reason", label: "Lý do", fieldtype: "Text" },
  ],
  permissions: assetPerms,
};


export const assetDisposalDef: DocTypeDef = {
  name: "Asset Disposal", module: "Assets", isSubmittable: true,
  namingRule: { kind: "series", pattern: "ADSP-{YYYY}-{#####}" },
  titleField: "asset", sortField: "modified",
  searchFields: ["name", "asset", "buyer"], controller: "asset",
  fields: [
    assetLink, companyLink,
    { fieldname: "disposal_date", label: "Ngày thanh lý", fieldtype: "Date", reqd: true, inListView: true },
    { fieldname: "disposal_type", label: "Hình thức", fieldtype: "Select",
      options: "Bán thanh lý\nHủy bỏ\nMất/hỏng", default: "Bán thanh lý", inListView: true },
    { fieldname: "proceeds", label: "Số tiền thu về", fieldtype: "Currency", default: "0", inListView: true },
    { fieldname: "proceeds_account", label: "TK thu tiền/phải thu", fieldtype: "Link", options: "Account", default: "1110" },
    { fieldname: "buyer", label: "Người mua", fieldtype: "Data", inListView: true },
    { fieldname: "prorata_depreciation", label: "Khấu hao prorata đến ngày thanh lý", fieldtype: "Currency", readOnly: true, allowOnSubmit: true, inListView: true },
    { fieldname: "net_book_value_at_disposal", label: "Giá trị còn lại khi thanh lý", fieldtype: "Currency", readOnly: true, allowOnSubmit: true, inListView: true },
    { fieldname: "gain_loss", label: "Lãi/(lỗ) thanh lý", fieldtype: "Currency", readOnly: true, allowOnSubmit: true, inListView: true },
    { fieldname: "reason", label: "Lý do", fieldtype: "Text" },
  ],
  permissions: assetPerms,
};


export const assetStocktakeItemDef: DocTypeDef = {
  name: "Asset Stocktake Item", module: "Assets", isSubmittable: false, isChild: true,
  namingRule: { kind: "uuid" }, titleField: "asset", sortField: "idx",
  searchFields: ["asset"], controller: "asset",
  fields: [
    { fieldname: "asset", label: "Tài sản", fieldtype: "Link", options: "Asset", reqd: true, inListView: true },
    { fieldname: "counted", label: "Đã kiểm thấy", fieldtype: "Check", inListView: true },
    { fieldname: "condition", label: "Tình trạng", fieldtype: "Select",
      options: "Tốt\nHư hỏng nhẹ\nHư hỏng nặng\nKhông tìm thấy", default: "Tốt", inListView: true },
    { fieldname: "actual_location", label: "Vị trí thực tế", fieldtype: "Data", inListView: true },
    { fieldname: "actual_custodian", label: "Người giữ thực tế", fieldtype: "Data", inListView: true },
    { fieldname: "remarks", label: "Ghi chú", fieldtype: "Text" },
  ],
  permissions: assetPerms,
};

export const assetStocktakeDef: DocTypeDef = {
  name: "Asset Stocktake", module: "Assets", isSubmittable: true,
  namingRule: { kind: "series", pattern: "ASTK-{YYYY}-{#####}" },
  titleField: "name", sortField: "modified",
  searchFields: ["name", "location"], controller: "asset",
  fields: [
    companyLink,
    { fieldname: "stocktake_date", label: "Ngày kiểm kê", fieldtype: "Date", reqd: true, inListView: true },
    { fieldname: "location", label: "Phạm vi vị trí/Chi nhánh", fieldtype: "Link", options: "Site", inListView: true },
    { fieldname: "total_counted", label: "Số tài sản kiểm thấy", fieldtype: "Int", readOnly: true, allowOnSubmit: true, inListView: true },
    { fieldname: "total_missing", label: "Số tài sản không tìm thấy", fieldtype: "Int", readOnly: true, allowOnSubmit: true, inListView: true },
    { fieldname: "items", label: "Dòng kiểm kê", fieldtype: "Table", options: "Asset Stocktake Item" },
  ],
  permissions: assetPerms,
};


export const assetHandoverItemDef: DocTypeDef = {
  name: "Asset Handover Item", module: "Assets", isSubmittable: false, isChild: true,
  namingRule: { kind: "uuid" }, titleField: "asset", sortField: "idx",
  searchFields: ["asset"], controller: "asset",
  fields: [
    { fieldname: "asset", label: "Tài sản", fieldtype: "Link", options: "Asset", reqd: true, inListView: true },
    { fieldname: "condition", label: "Tình trạng khi bàn giao", fieldtype: "Select",
      options: "Tốt\nHư hỏng nhẹ\nHư hỏng nặng", default: "Tốt", inListView: true },
    { fieldname: "accessories", label: "Phụ kiện kèm theo", fieldtype: "Text" },
  ],
  permissions: assetPerms,
};

export const assetHandoverDef: DocTypeDef = {
  name: "Asset Handover", module: "Assets", isSubmittable: true,
  namingRule: { kind: "series", pattern: "AHOV-{YYYY}-{#####}" },
  titleField: "name", sortField: "modified",
  searchFields: ["name", "from_custodian", "to_custodian"], controller: "asset",
  fields: [
    companyLink,
    { fieldname: "handover_date", label: "Ngày bàn giao", fieldtype: "Date", reqd: true, inListView: true },
    { fieldname: "from_custodian", label: "Người bàn giao", fieldtype: "Data", inListView: true },
    { fieldname: "to_custodian", label: "Người nhận", fieldtype: "Data", reqd: true, inListView: true },
    { fieldname: "to_location", label: "Vị trí sau bàn giao", fieldtype: "Link", options: "Site", inListView: true },
    { fieldname: "handed_over_by", label: "Ký người bàn giao", fieldtype: "Data" },
    { fieldname: "received_by", label: "Ký người nhận", fieldtype: "Data" },
    { fieldname: "confirmed", label: "Hai bên đã ký xác nhận", fieldtype: "Check", inListView: true },
    { fieldname: "items", label: "Tài sản bàn giao", fieldtype: "Table", options: "Asset Handover Item" },
  ],
  permissions: assetPerms,
};

export const assetDoctypes: DocTypeDef[] = [
  assetCategoryDef, assetDef, assetMovementDef,
  assetMaintenanceDef, assetRepairDef, assetValueAdjustmentDef, assetDisposalDef,
  assetStocktakeItemDef, assetStocktakeDef,
  assetHandoverItemDef, assetHandoverDef,
];
