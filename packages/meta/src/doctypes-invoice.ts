import type { DocPermission, DocTypeDef } from "./types.js";

function perm(role: string, over: Partial<DocPermission> = {}): DocPermission {
  return { role, permlevel: 0, read: true, write: true, create: true, delete: true,
    submit: true, cancel: true, amend: true, report: true, export: true,
    print: true, share: true, ifOwner: false, ...over };
}
const readOnly = { write: false, create: false, delete: false, submit: false, cancel: false, amend: false };

export const invoiceItemDef: DocTypeDef = {
  name: "Sales Invoice Item", module: "Selling", isSubmittable: false, isChild: true,
  namingRule: { kind: "uuid" }, titleField: "item_code", sortField: "idx",
  searchFields: ["item_code"], controller: "invoice",
  fields: [
    { fieldname: "item_code", label: "Mã hàng", fieldtype: "Link", options: "Item", reqd: true, inListView: true },
    { fieldname: "item_name", label: "Tên hàng", fieldtype: "Data", inListView: true },
    { fieldname: "qty", label: "Số lượng", fieldtype: "Decimal", reqd: true, inListView: true },
    { fieldname: "uom", label: "Đơn vị", fieldtype: "Link", options: "UOM", inListView: true },
    { fieldname: "rate", label: "Đơn giá", fieldtype: "Currency", reqd: true, inListView: true },
    { fieldname: "discount_percent", label: "Chiết khấu %", fieldtype: "Percent" },
    { fieldname: "amount", label: "Thành tiền", fieldtype: "Currency", readOnly: true, inListView: true },
    { fieldname: "net_amount", label: "Tiền chưa thuế", fieldtype: "Currency", readOnly: true },
    { fieldname: "income_account", label: "TK doanh thu", fieldtype: "Link", options: "Account" },
    { fieldname: "expense_account", label: "TK chi phí/kho", fieldtype: "Link", options: "Account" },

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
  permissions: [perm("System Manager"), perm("Accountant"), perm("Sales User")],
};

export const invoiceTaxDef: DocTypeDef = {
  name: "Sales Taxes and Charges", module: "Selling", isSubmittable: false, isChild: true,
  namingRule: { kind: "uuid" }, titleField: "description", sortField: "idx",
  searchFields: ["description"], controller: "invoice",
  fields: [
    { fieldname: "charge_type", label: "Kiểu tính", fieldtype: "Select", reqd: true, inListView: true,
      options: "ON_NET_TOTAL\nON_PREVIOUS_ROW_AMOUNT\nON_PREVIOUS_ROW_TOTAL\nACTUAL", default: "ON_NET_TOTAL" },
    { fieldname: "description", label: "Mô tả", fieldtype: "Data", inListView: true },
    { fieldname: "account_head", label: "TK thuế", fieldtype: "Link", options: "Account", inListView: true },
    { fieldname: "rate", label: "Thuế suất %", fieldtype: "Percent", inListView: true },
    { fieldname: "row_id", label: "Dòng tham chiếu", fieldtype: "Int" },
    { fieldname: "tax_amount", label: "Tiền thuế", fieldtype: "Currency", inListView: true },
    { fieldname: "included_in_print_rate", label: "Giá đã gồm thuế", fieldtype: "Check" },
    { fieldname: "add_deduct", label: "Cộng/Trừ", fieldtype: "Select", options: "Add\nDeduct", default: "Add" },
  ],
  permissions: [perm("System Manager"), perm("Accountant"), perm("Sales User")],
};

const invoiceFields = (partyField: string, partyLabel: string, partyOptions: string) => [
  { fieldname: "company", label: "Công ty", fieldtype: "Link" as const, options: "Company", reqd: true, inListView: true, inStandardFilter: true },
  { fieldname: partyField, label: partyLabel, fieldtype: "Link" as const, options: partyOptions, reqd: true, inListView: true, inStandardFilter: true },
  { fieldname: "posting_date", label: "Ngày hóa đơn", fieldtype: "Date" as const, reqd: true, inListView: true, inStandardFilter: true },
  { fieldname: "due_date", label: "Ngày đến hạn", fieldtype: "Date" as const, inListView: true },
  { fieldname: "payment_terms_template", label: "Điều khoản thanh toán", fieldtype: "Data" as const },
  { fieldname: "currency", label: "Tiền tệ", fieldtype: "Link" as const, options: "Currency", default: "VND" },
  { fieldname: "exchange_rate", label: "Tỷ giá ghi sổ", fieldtype: "Decimal" as const },
  { fieldname: "price_list", label: "Bảng giá", fieldtype: "Data" as const },
  { fieldname: "tax_template", label: "Mẫu thuế", fieldtype: "Data" as const },
  { fieldname: "discount_amount", label: "Chiết khấu tổng", fieldtype: "Currency" as const },
  { fieldname: "is_return", label: "Hóa đơn trả hàng", fieldtype: "Check" as const },
  { fieldname: "return_against", label: "Trả cho hóa đơn", fieldtype: "Data" as const },
  { fieldname: "status", label: "Trạng thái thanh toán", fieldtype: "Data" as const, readOnly: true, allowOnSubmit: true, inListView: true },
  { fieldname: "net_total", label: "Tiền chưa thuế", fieldtype: "Currency" as const, readOnly: true, inListView: true },
  { fieldname: "total_taxes", label: "Tổng thuế", fieldtype: "Currency" as const, readOnly: true },
  { fieldname: "grand_total", label: "Tổng thanh toán", fieldtype: "Currency" as const, readOnly: true, inListView: true },
  { fieldname: "base_grand_total", label: "Tổng quy đổi (tiền công ty)", fieldtype: "Currency" as const, readOnly: true },
  { fieldname: "outstanding_amount", label: "Còn phải thu/trả", fieldtype: "Currency" as const, readOnly: true, inListView: true },
  { fieldname: "remarks", label: "Diễn giải", fieldtype: "Text" as const, allowOnSubmit: true },
  { fieldname: "items", label: "Dòng hàng", fieldtype: "Table" as const, options: "Sales Invoice Item" },
  { fieldname: "taxes", label: "Dòng thuế", fieldtype: "Table" as const, options: "Sales Taxes and Charges" },
];

export const salesInvoiceDef: DocTypeDef = {
  name: "Sales Invoice", module: "Selling", isSubmittable: true,
  namingRule: { kind: "series", pattern: "SINV-{YYYY}-{#####}" },
  titleField: "name", sortField: "modified",
  searchFields: ["name", "customer", "company"], controller: "invoice",
  fields: invoiceFields("customer", "Khách hàng", "Customer"),
  permissions: [
    perm("System Manager"), perm("Accountant", { delete: false }),
    perm("Sales User", { delete: false }), perm("Stock User", readOnly),
  ],
};

export const purchaseInvoiceDef: DocTypeDef = {
  name: "Purchase Invoice", module: "Buying", isSubmittable: true,
  namingRule: { kind: "series", pattern: "PINV-{YYYY}-{#####}" },
  titleField: "name", sortField: "modified",
  searchFields: ["name", "supplier", "company"], controller: "invoice",
  fields: invoiceFields("supplier", "Nhà cung cấp", "Supplier"),
  permissions: [
    perm("System Manager"), perm("Accountant", { delete: false }),
    perm("Sales User", readOnly), perm("Stock User", { delete: false, cancel: false }),
  ],
};

export const invoiceDoctypes: DocTypeDef[] = [
  salesInvoiceDef, purchaseInvoiceDef, invoiceItemDef, invoiceTaxDef,
];
