"use client";
import type { DocTypeDef } from "@hass/meta";
import { ChildGrid } from "@hass/ui";

export function ChildGridSection({ childDef, rows, disabled, onChange, totals }: {
  childDef: DocTypeDef | undefined;
  rows: Record<string, unknown>[];
  disabled: boolean;
  onChange: (rows: Record<string, unknown>[]) => void;
  totals?: Record<string, string>;
}) {
  if (!childDef) return <p className="text-muted-foreground">Chưa có định nghĩa bảng con.</p>;
  return <ChildGrid fields={childDef.fields} rows={rows} disabled={disabled} onChange={onChange} {...(totals ? { totals } : {})} />;
}
