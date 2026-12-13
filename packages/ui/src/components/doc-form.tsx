"use client";
import type { DocField } from "@hass/meta";
import * as React from "react";
import { Checkbox, Input, Label, Select, Textarea } from "./primitives.js";

export interface DocFormProps {
  fields: DocField[];
  values: Record<string, unknown>;
  docstatus: number;
  errors?: Record<string, string>;
  onChange: (fieldname: string, value: unknown) => void;
  renderLink?: (field: DocField, value: string, onChange: (v: string) => void, disabled: boolean) => React.ReactNode;
  renderTable?: (field: DocField) => React.ReactNode;
}

function dependsSatisfied(field: DocField, values: Record<string, unknown>): boolean {
  if (!field.dependsOn) return true;
  const expr = field.dependsOn.replace(/^eval:/, "").trim();
  const match = expr.match(/^doc\.([a-z0-9_]+)\s*==\s*['"](.+)['"]$/);
  if (match?.[1]) return String(values[match[1]] ?? "") === match[2];
  const bare = expr.match(/^doc\.([a-z0-9_]+)$/);
  if (bare?.[1]) return Boolean(values[bare[1]]);
  return true;
}

export function fieldDisabled(field: DocField, docstatus: number): boolean {
  if (field.readOnly) return true;
  if (docstatus === 2) return true;
  if (docstatus === 1) return !field.allowOnSubmit;
  return false;
}

export function DocForm({ fields, values, docstatus, errors, onChange, renderLink, renderTable }: DocFormProps) {
  const visible = fields.filter((f) => !f.hidden && dependsSatisfied(f, values));
  const scalar = visible.filter((f) => f.fieldtype !== "Table");
  const tables = visible.filter((f) => f.fieldtype === "Table");
  return (
    <div className="space-y-6">
      <section aria-label="Thông tin chính" className="grid grid-cols-1 gap-x-6 gap-y-4 md:grid-cols-2">
        {scalar.map((field) => {
          const disabled = fieldDisabled(field, docstatus);
          const value = values[field.fieldname];
          const error = errors?.[field.fieldname];
          const id = `field-${field.fieldname}`;
          return (
            <div key={field.fieldname} className={field.fieldtype === "Text" ? "space-y-1.5 md:col-span-2" : "space-y-1.5"}>
              <Label htmlFor={id}>
                {field.label}
                {field.reqd && <span className="text-danger"> *</span>}
              </Label>
              {field.fieldtype === "Text" ? (
                <Textarea id={id} disabled={disabled} readOnly={disabled} value={String(value ?? "")}
                  onChange={(e) => onChange(field.fieldname, e.target.value)} />
              ) : field.fieldtype === "Select" ? (
                <Select ariaLabel={field.label} disabled={disabled} value={String(value ?? "")}
                  onValueChange={(v) => onChange(field.fieldname, v)}
                  options={(field.options ?? "").split("\n").filter(Boolean).map((o) => ({ value: o, label: o }))} />
              ) : field.fieldtype === "Check" ? (
                <div className="flex h-8 items-center gap-2">
                  <Checkbox checked={value === true} label={field.label}
                    onCheckedChange={(v) => !disabled && onChange(field.fieldname, v)} />
                  <span className="text-muted-foreground">{value === true ? "Có" : "Không"}</span>
                </div>
              ) : field.fieldtype === "Link" && renderLink ? (
                renderLink(field, String(value ?? ""), (v) => onChange(field.fieldname, v), disabled)
              ) : (
                <Input
                  id={id}
                  disabled={disabled}
                  readOnly={disabled}
                  type={field.fieldtype === "Date" ? "date" : field.fieldtype === "Datetime" ? "datetime-local" : "text"}
                  inputMode={["Decimal", "Currency", "Percent", "Int"].includes(field.fieldtype) ? "decimal" : undefined}
                  className={["Decimal", "Currency", "Percent"].includes(field.fieldtype) ? "text-right font-mono" : undefined}
                  value={String(value ?? "")}
                  onChange={(e) => onChange(field.fieldname, field.fieldtype === "Int" ? Number(e.target.value) || 0 : e.target.value)}
                />
              )}
              {error && <p role="alert" className="text-[12px] text-danger">{error}</p>}
            </div>
          );
        })}
      </section>
      {tables.map((field) => (
        <section key={field.fieldname} aria-label={field.label} className="space-y-2">
          <h2 className="text-[13px] font-semibold">{field.label}</h2>
          {renderTable ? renderTable(field) : null}
        </section>
      ))}
    </div>
  );
}
