import type { DocPermission, DocTypeDef } from "./types.js";

function perm(role: string, over: Partial<DocPermission> = {}): DocPermission {
  return {
    role, permlevel: 0, read: true, write: true, create: true, delete: true,
    submit: true, cancel: true, amend: true, report: true, export: true,
    print: true, share: true, ifOwner: false, ...over,
  };
}

/** DocType kernel mẫu cho UI động M2; module nghiệp vụ M3+ khai báo DocType riêng. */
export const taskItemDef: DocTypeDef = {
  name: "Task Item", module: "Kernel", isSubmittable: false, isChild: true,
  namingRule: { kind: "uuid" }, titleField: "description", sortField: "idx",
  searchFields: ["description"], controller: "kernel",
  fields: [
    { fieldname: "description", label: "Mô tả", fieldtype: "Data", reqd: true, inListView: true },
    { fieldname: "qty", label: "Số lượng", fieldtype: "Decimal", inListView: true },
    { fieldname: "rate", label: "Đơn giá", fieldtype: "Currency", inListView: true },
    { fieldname: "amount", label: "Thành tiền", fieldtype: "Currency", readOnly: true, inListView: true },
  ],
  permissions: [perm("System Manager")],
};

export const taskDef: DocTypeDef = {
  name: "Task", module: "Kernel", isSubmittable: true,
  namingRule: { kind: "series", pattern: "TASK-{YYYY}-{#####}" },
  titleField: "title", sortField: "modified", searchFields: ["title", "name"],
  controller: "kernel",
  fields: [
    { fieldname: "title", label: "Tiêu đề", fieldtype: "Data", reqd: true, inListView: true, inStandardFilter: true },
    { fieldname: "status", label: "Trạng thái", fieldtype: "Select", options: "Mở\nĐang làm\nHoàn thành", default: "Mở", inListView: true, inStandardFilter: true, allowOnSubmit: true },
    { fieldname: "priority", label: "Ưu tiên", fieldtype: "Select", options: "Thấp\nTrung bình\nCao", default: "Trung bình", inListView: true, inStandardFilter: true },
    { fieldname: "company", label: "Công ty", fieldtype: "Link", options: "Company", inListView: true, inStandardFilter: true },
    { fieldname: "site", label: "Chi nhánh", fieldtype: "Link", options: "Site", inListView: true },
    { fieldname: "due_date", label: "Hạn", fieldtype: "Date", inListView: true },
    { fieldname: "budget", label: "Ngân sách", fieldtype: "Currency", inListView: true },
    { fieldname: "description", label: "Mô tả", fieldtype: "Text" },
    { fieldname: "items", label: "Hạng mục", fieldtype: "Table", options: "Task Item" },
  ],
  permissions: [
    perm("System Manager"),
    perm("Accountant", { delete: false }),
    perm("Sales User", { delete: false, cancel: false }),
    perm("Stock User", { create: false, write: false, submit: false, cancel: false, amend: false, delete: false }),
  ],
};

export const kernelDoctypes: DocTypeDef[] = [taskDef, taskItemDef];
