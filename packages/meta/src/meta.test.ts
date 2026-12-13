import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  buildFormLayout,
  buildListColumns,
  buildStandardFilters,
  buildZodSchema,
  type DocTypeDef,
} from "./index.js";

const basePerm = {
  role: "System Manager",
  permlevel: 0,
  read: true,
  write: true,
  create: true,
  delete: true,
  submit: true,
  cancel: true,
  amend: true,
  report: true,
  export: true,
  print: true,
  share: true,
  ifOwner: false,
};

export const salesInvoice: DocTypeDef = {
  name: "Sales Invoice",
  module: "Accounts",
  isSubmittable: true,
  namingRule: { kind: "series", pattern: "SINV-{YYYY}-{#####}" },
  titleField: "customer",
  sortField: "posting_date",
  searchFields: ["customer", "name"],
  fields: [
    { fieldname: "customer", label: "Khách hàng", fieldtype: "Link", options: "Customer", reqd: true, inListView: true, inStandardFilter: true },
    { fieldname: "posting_date", label: "Ngày ghi sổ", fieldtype: "Date", reqd: true, inListView: true },
    { fieldname: "grand_total", label: "Tổng tiền", fieldtype: "Currency", readOnly: true, inListView: true, precision: 2 },
    { fieldname: "status", label: "Trạng thái", fieldtype: "Select", options: "Nháp\nĐã ghi sổ\nĐã hủy", default: "Nháp", inStandardFilter: true },
    { fieldname: "items", label: "Dòng hàng", fieldtype: "Table", options: "Sales Invoice Item" },
    { fieldname: "internal_note", label: "Ghi chú nội bộ", fieldtype: "Text", hidden: true, permlevel: 1 },
  ],
  permissions: [basePerm],
  controller: "SalesInvoiceController",
};

const customer: DocTypeDef = {
  name: "Customer",
  module: "Selling",
  isSubmittable: false,
  namingRule: { kind: "field", field: "customer_name" },
  titleField: "customer_name",
  sortField: "customer_name",
  searchFields: ["customer_name"],
  fields: [
    { fieldname: "customer_name", label: "Tên khách hàng", fieldtype: "Data", reqd: true, unique: true, inListView: true },
    { fieldname: "credit_limit", label: "Hạn mức tín dụng", fieldtype: "Currency", precision: 2 },
    { fieldname: "disabled", label: "Ngừng sử dụng", fieldtype: "Check", default: false },
  ],
  permissions: [basePerm],
  controller: "CustomerController",
};

const warehouse: DocTypeDef = {
  name: "Warehouse",
  module: "Stock",
  isSubmittable: false,
  isTree: true,
  namingRule: { kind: "uuid" },
  titleField: "warehouse_name",
  sortField: "warehouse_name",
  searchFields: ["warehouse_name"],
  fields: [
    { fieldname: "warehouse_name", label: "Tên kho", fieldtype: "Data", reqd: true, inListView: true },
    { fieldname: "is_group", label: "Là nhóm", fieldtype: "Check", default: false },
  ],
  permissions: [basePerm],
  controller: "WarehouseController",
};

describe("M1-T01 metadata DocType", () => {
  it("snapshot cấu hình sinh từ 3 DocType mẫu", () => {
    for (const def of [salesInvoice, customer, warehouse]) {
      expect({
        columns: buildListColumns(def),
        filters: buildStandardFilters(def),
        form: buildFormLayout(def),
      }).toMatchSnapshot(def.name);
    }
  });

  it("Zod: dữ liệu hợp lệ qua, thiếu trường bắt buộc và tiền sai định dạng bị chặn", () => {
    const schema = buildZodSchema(salesInvoice);
    const ok = schema.safeParse({
      customer: "CUST-001",
      posting_date: "2026-12-13",
      grand_total: "289.83",
      status: "Nháp",
      items: [{ item_code: "A" }],
    });
    expect(ok.success).toBe(true);
    expect(schema.safeParse({ posting_date: "2026-12-13" }).success).toBe(false);
    expect(
      schema.safeParse({ customer: "C", posting_date: "2026-12-13", grand_total: 289.83 }).success,
    ).toBe(false); // P3: tiền trên API là chuỗi decimal, không phải number
    expect(
      schema.safeParse({ customer: "C", posting_date: "13/12/2026" }).success,
    ).toBe(false);
  });

  it("fast-check: dữ liệu sinh đúng kiểu luôn qua validate", () => {
    const schema = buildZodSchema(customer);
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 40 }),
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.boolean(),
        (name, limit, disabled) => {
          const result = schema.safeParse({
            customer_name: name,
            credit_limit: `${limit}.00`,
            disabled,
          });
          return result.success;
        },
      ),
      { numRuns: 500 },
    );
  });
});
