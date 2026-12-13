"use client";
import type { DocTypeDef } from "@hass/meta";
import { ChildGrid } from "@hass/ui";
import { LinkField } from "./link-field";

export function ChildGridSection({ childDef, rows, disabled, onChange, totals }: {
  childDef: DocTypeDef | undefined;
  rows: Record<string, unknown>[];
  disabled: boolean;
  onChange: (rows: Record<string, unknown>[]) => void;
  totals?: Record<string, string>;
}) {
  if (!childDef) return <p className="text-muted-foreground">Chưa có định nghĩa bảng con.</p>;
  return (
    <ChildGrid
      fields={childDef.fields} rows={rows} disabled={disabled} onChange={onChange}
      {...(totals ? { totals } : {})}
      renderCell={(field, value, onCellChange, cellDisabled, rowIndex) => (
        <LinkField doctype={field.options ?? ""} value={value} disabled={cellDisabled}
          label={`${field.label} dòng ${rowIndex + 1}`} onChange={onCellChange} />
      )}
    />
  );
}
