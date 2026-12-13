import type { DocPermission, DocTypeDef } from "./types.js";

function perm(role: string, over: Partial<DocPermission> = {}): DocPermission {
  return { role, permlevel: 0, read: true, write: true, create: true, delete: true,
    submit: true, cancel: true, amend: true, report: true, export: true,
    print: true, share: true, ifOwner: false, ...over };
}
const readOnly = { write: false, create: false, delete: false, submit: false, cancel: false, amend: false };

export const paymentEntryReferenceDef: DocTypeDef = {
  name: "Payment Entry Reference", module: "Accounting", isSubmittable: false, isChild: true,
  namingRule: { kind: "uuid" }, titleField: "reference_name", sortField: "idx",
  searchFields: ["reference_name"], controller: "payment",
  fields: [
    { fieldname: "reference_doctype", label: "Loại chứng từ", fieldtype: "Select", reqd: true,
      options: "Sales Invoice\nPurchase Invoice", inListView: true },
    { fieldname: "reference_name", label: "Hóa đơn", fieldtype: "Data", reqd: true, inListView: true },
    { fieldname: "due_date", label: "Ngày đến hạn", fieldtype: "Date", readOnly: true, inListView: true },
    { fieldname: "total_amount", label: "Tổng hóa đơn", fieldtype: "Currency", readOnly: true, inListView: true },
    { fieldname: "outstanding_amount", label: "Còn phải thu/trả", fieldtype: "Currency", readOnly: true, inListView: true },
    { fieldname: "allocated_amount", label: "Số tiền phân bổ", fieldtype: "Currency", reqd: true, inListView: true },
  ],
  permissions: [perm("System Manager"), perm("Accountant")],
};

export const paymentEntryDef: DocTypeDef = {
  name: "Payment Entry", module: "Accounting", isSubmittable: true,
  namingRule: { kind: "series", pattern: "PAY-{YYYY}-{#####}" },
  titleField: "name", sortField: "modified",
  searchFields: ["name", "party", "company", "reference_no"], controller: "payment",
  fields: [
    { fieldname: "payment_type", label: "Loại thanh toán", fieldtype: "Select", reqd: true,
      options: "Receive\nPay\nInternal Transfer", default: "Receive", inListView: true, inStandardFilter: true },
    { fieldname: "company", label: "Công ty", fieldtype: "Link", options: "Company", reqd: true,
      inListView: true, inStandardFilter: true },
    { fieldname: "posting_date", label: "Ngày thanh toán", fieldtype: "Date", reqd: true,
      inListView: true, inStandardFilter: true },
    { fieldname: "party_type", label: "Loại đối tác", fieldtype: "Select",
      options: "Customer\nSupplier", inListView: true },
    { fieldname: "party", label: "Đối tác", fieldtype: "Data", inListView: true, inStandardFilter: true },
    { fieldname: "paid_from", label: "Tài khoản chi", fieldtype: "Link", options: "Account", inListView: true },
    { fieldname: "paid_to", label: "Tài khoản thu", fieldtype: "Link", options: "Account", inListView: true },
    { fieldname: "paid_amount", label: "Số tiền", fieldtype: "Currency", reqd: true, inListView: true },
    { fieldname: "received_amount", label: "Số tiền nhận", fieldtype: "Currency" },
    { fieldname: "currency", label: "Tiền tệ", fieldtype: "Link", options: "Currency", default: "VND" },
    { fieldname: "exchange_rate", label: "Tỷ giá thanh toán", fieldtype: "Decimal" },
    { fieldname: "mode_of_payment", label: "Phương thức", fieldtype: "Select",
      options: "Tiền mặt\nChuyển khoản\nSéc\nThẻ", default: "Chuyển khoản" },
    { fieldname: "reference_no", label: "Số tham chiếu", fieldtype: "Data", inListView: true },
    { fieldname: "reference_date", label: "Ngày tham chiếu", fieldtype: "Date" },
    { fieldname: "bank_account", label: "Tài khoản ngân hàng", fieldtype: "Data" },
    { fieldname: "payment_request", label: "Yêu cầu thanh toán", fieldtype: "Data" },
    { fieldname: "allocate_automatically", label: "Phân bổ tự động", fieldtype: "Check", default: false },
    { fieldname: "write_off_amount", label: "Số tiền xóa nợ", fieldtype: "Currency" },
    { fieldname: "write_off_account", label: "TK xóa nợ", fieldtype: "Link", options: "Account" },
    { fieldname: "deduction_amount", label: "Số tiền khấu trừ", fieldtype: "Currency" },
    { fieldname: "deduction_account", label: "TK khấu trừ", fieldtype: "Link", options: "Account" },
    { fieldname: "status", label: "Trạng thái", fieldtype: "Data", readOnly: true,
      allowOnSubmit: true, inListView: true },
    { fieldname: "total_allocated_amount", label: "Đã phân bổ", fieldtype: "Currency",
      readOnly: true, allowOnSubmit: true, inListView: true },
    { fieldname: "unallocated_amount", label: "Chưa phân bổ (tạm ứng)", fieldtype: "Currency",
      readOnly: true, allowOnSubmit: true, inListView: true },
    { fieldname: "remarks", label: "Diễn giải", fieldtype: "Text", allowOnSubmit: true },
    { fieldname: "references", label: "Phân bổ hóa đơn", fieldtype: "Table",
      options: "Payment Entry Reference" },
  ],
  permissions: [
    perm("System Manager"), perm("Accountant", { delete: false }),
    perm("Sales User", readOnly), perm("Stock User", readOnly),
  ],
};

export const paymentRequestDef: DocTypeDef = {
  name: "Payment Request", module: "Accounting", isSubmittable: true,
  namingRule: { kind: "series", pattern: "PREQ-{YYYY}-{#####}" },
  titleField: "name", sortField: "modified",
  searchFields: ["name", "party", "company", "reference_name"], controller: "payment-request",
  fields: [
    { fieldname: "company", label: "Công ty", fieldtype: "Link", options: "Company", reqd: true,
      inListView: true, inStandardFilter: true },
    { fieldname: "party_type", label: "Loại đối tác", fieldtype: "Select", reqd: true,
      options: "Customer\nSupplier", default: "Customer", inListView: true },
    { fieldname: "party", label: "Đối tác", fieldtype: "Data", reqd: true, inListView: true },
    { fieldname: "amount", label: "Số tiền yêu cầu", fieldtype: "Currency", reqd: true, inListView: true },
    { fieldname: "currency", label: "Tiền tệ", fieldtype: "Link", options: "Currency", default: "VND" },
    { fieldname: "posting_date", label: "Ngày yêu cầu", fieldtype: "Date", reqd: true, inListView: true },
    { fieldname: "due_date", label: "Ngày đến hạn", fieldtype: "Date", inListView: true },
    { fieldname: "reference_doctype", label: "Loại chứng từ", fieldtype: "Select",
      options: "Sales Invoice\nPurchase Invoice" },
    { fieldname: "reference_name", label: "Hóa đơn", fieldtype: "Data", inListView: true },
    { fieldname: "status", label: "Trạng thái", fieldtype: "Data", readOnly: true,
      allowOnSubmit: true, inListView: true },
    { fieldname: "payment_entry", label: "Phiếu thu/chi", fieldtype: "Data", readOnly: true,
      allowOnSubmit: true },
    { fieldname: "remarks", label: "Diễn giải", fieldtype: "Text", allowOnSubmit: true },
  ],
  permissions: [
    perm("System Manager"), perm("Accountant", { delete: false }),
    perm("Sales User", { delete: false, cancel: false }), perm("Stock User", readOnly),
  ],
};

export const paymentDoctypes: DocTypeDef[] = [
  paymentEntryDef, paymentEntryReferenceDef, paymentRequestDef,
];
