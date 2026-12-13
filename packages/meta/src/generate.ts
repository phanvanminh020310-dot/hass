import { z, type ZodTypeAny } from "zod";
import type { DocField, DocTypeDef } from "./types.js";

/** Chuỗi decimal trên API (P3): cấm number cho tiền/số lượng. */
const decimalString = z
  .string()
  .regex(/^-?\d+(\.\d+)?$/, "Phải là chuỗi số thập phân");
const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày phải dạng YYYY-MM-DD");

function fieldSchema(field: DocField): ZodTypeAny {
  switch (field.fieldtype) {
    case "Data":
    case "Text":
    case "Code":
    case "Link":
    case "DynamicLink":
    case "Attach":
      return z.string().min(field.reqd ? 1 : 0);
    case "Int":
      return z.number().int();
    case "Decimal":
    case "Currency":
    case "Percent":
      return decimalString;
    case "Date":
      return dateString;
    case "Datetime":
      return z.string().datetime({ offset: true });
    case "Select": {
      const options = (field.options ?? "").split("\n").filter(Boolean);
      return options.length > 0
        ? z.enum(options as [string, ...string[]])
        : z.string();
    }
    case "Check":
      return z.boolean();
    case "Table":
      return z.array(z.record(z.string(), z.unknown()));
  }
}

/** Sinh Zod schema từ metadata: trường reqd bắt buộc, còn lại optional+nullable. */
export function buildZodSchema(def: DocTypeDef): z.ZodObject<Record<string, ZodTypeAny>> {
  const shape: Record<string, ZodTypeAny> = {};
  for (const field of def.fields) {
    const base = fieldSchema(field);
    shape[field.fieldname] = field.reqd ? base : base.nullable().optional();
  }
  return z.object(shape);
}

export interface ListColumn {
  fieldname: string;
  label: string;
  fieldtype: DocField["fieldtype"];
}

export function buildListColumns(def: DocTypeDef): ListColumn[] {
  return def.fields
    .filter((f) => f.inListView && !f.hidden)
    .map((f) => ({ fieldname: f.fieldname, label: f.label, fieldtype: f.fieldtype }));
}

export interface StandardFilter {
  fieldname: string;
  label: string;
  fieldtype: DocField["fieldtype"];
  options?: string[];
}

export function buildStandardFilters(def: DocTypeDef): StandardFilter[] {
  return def.fields
    .filter((f) => f.inStandardFilter && !f.hidden)
    .map((f) => {
      const filter: StandardFilter = {
        fieldname: f.fieldname,
        label: f.label,
        fieldtype: f.fieldtype,
      };
      if (f.fieldtype === "Select" && f.options) {
        filter.options = f.options.split("\n").filter(Boolean);
      }
      return filter;
    });
}

export interface FormFieldLayout {
  fieldname: string;
  label: string;
  fieldtype: DocField["fieldtype"];
  reqd: boolean;
  readOnly: boolean;
  permlevel: number;
  dependsOn?: string;
}

/** Layout form: bỏ field hidden; giữ thứ tự khai báo; Table ở section riêng cuối. */
export function buildFormLayout(def: DocTypeDef): { fields: FormFieldLayout[]; tables: FormFieldLayout[] } {
  const visible = def.fields.filter((f) => !f.hidden);
  const toLayout = (f: DocField): FormFieldLayout => {
    const layout: FormFieldLayout = {
      fieldname: f.fieldname,
      label: f.label,
      fieldtype: f.fieldtype,
      reqd: f.reqd ?? false,
      readOnly: f.readOnly ?? false,
      permlevel: f.permlevel ?? 0,
    };
    if (f.dependsOn) layout.dependsOn = f.dependsOn;
    return layout;
  };
  return {
    fields: visible.filter((f) => f.fieldtype !== "Table").map(toLayout),
    tables: visible.filter((f) => f.fieldtype === "Table").map(toLayout),
  };
}
