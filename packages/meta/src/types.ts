/** Metadata DocType theo AGENTS.md §4.1. */
export type FieldType =
  | "Data"
  | "Text"
  | "Int"
  | "Decimal"
  | "Currency"
  | "Percent"
  | "Date"
  | "Datetime"
  | "Select"
  | "Check"
  | "Link"
  | "DynamicLink"
  | "Table"
  | "Attach"
  | "Code";

export interface DocField {
  fieldname: string;
  label: string;
  fieldtype: FieldType;
  reqd?: boolean;
  unique?: boolean;
  readOnly?: boolean;
  hidden?: boolean;
  /** Select: các lựa chọn cách nhau bằng \n. Link/Table: tên DocType đích. */
  options?: string;
  default?: string | number | boolean;
  dependsOn?: string;
  mandatoryDependsOn?: string;
  fetchFrom?: string;
  inListView?: boolean;
  inStandardFilter?: boolean;
  allowOnSubmit?: boolean;
  noCopy?: boolean;
  setOnlyOnce?: boolean;
  precision?: number;
  permlevel?: number;
}

export type NamingRule =
  | { kind: "series"; pattern: string }
  | { kind: "field"; field: string }
  | { kind: "uuid" };

export interface DocPermission {
  role: string;
  permlevel: number;
  read: boolean;
  write: boolean;
  create: boolean;
  delete: boolean;
  submit: boolean;
  cancel: boolean;
  amend: boolean;
  report: boolean;
  export: boolean;
  print: boolean;
  share: boolean;
  ifOwner: boolean;
}

export interface DocTypeDef {
  name: string;
  module: string;
  isSubmittable: boolean;
  isChild?: boolean;
  isTree?: boolean;
  isSingle?: boolean;
  namingRule: NamingRule;
  titleField: string;
  sortField: string;
  searchFields: string[];
  fields: DocField[];
  permissions: DocPermission[];
  controller: string;
}

export function fieldByName(def: DocTypeDef, fieldname: string): DocField | undefined {
  return def.fields.find((f) => f.fieldname === fieldname);
}
