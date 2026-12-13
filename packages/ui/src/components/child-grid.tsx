"use client";
import type { DocField } from "@hass/meta";
import { Plus, Trash2 } from "lucide-react";
import * as React from "react";
import { cn } from "../lib/utils.js";
import { Button } from "./button.js";
import { Input } from "./primitives.js";

export interface ChildGridProps {
  fields: DocField[];
  rows: Record<string, unknown>[];
  disabled?: boolean;
  onChange: (rows: Record<string, unknown>[]) => void;
  /** Tổng cột do server trả (P1: frontend không tự tính tiền). */
  totals?: Record<string, string>;
  /** Ô tùy biến (ví dụ Link autocomplete) do lớp web cung cấp. */
  renderCell?: (field: DocField, value: string, onChange: (v: string) => void,
    disabled: boolean, rowIndex: number) => React.ReactNode;
}

export function parsePastedRows(text: string, fields: DocField[]): Record<string, unknown>[] {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      const cells = line.split("\t");
      const row: Record<string, unknown> = {};
      fields.forEach((field, i) => {
        row[field.fieldname] = cells[i]?.trim() ?? "";
      });
      return row;
    });
}

export function ChildGrid({ fields, rows, disabled, onChange, totals, renderCell }: ChildGridProps) {
  const visible = fields.filter((f) => !f.hidden);
  const [scrollTop, setScrollTop] = React.useState(0);
  const rowHeight = 36;
  const viewport = 360;
  const virtualize = rows.length > 100;
  const start = virtualize ? Math.max(0, Math.floor(scrollTop / rowHeight) - 5) : 0;
  const end = virtualize ? Math.min(rows.length, start + Math.ceil(viewport / rowHeight) + 10) : rows.length;
  const visibleRows = rows.slice(start, end);

  const update = (index: number, fieldname: string, value: string) =>
    onChange(rows.map((row, i) => (i === index ? { ...row, [fieldname]: value } : row)));
  const addRow = () => onChange([...rows, Object.fromEntries(visible.map((f) => [f.fieldname, f.default ?? ""]))]);
  const removeRow = (index: number) => onChange(rows.filter((_, i) => i !== index));

  const onPaste = (e: React.ClipboardEvent) => {
    const text = e.clipboardData.getData("text");
    if (!text.includes("\t") && !text.includes("\n")) return;
    e.preventDefault();
    onChange([...rows, ...parsePastedRows(text, visible)]);
  };

  const gridTemplate = `36px repeat(${visible.length}, minmax(110px, 1fr)) 36px`;
  return (
    <div className="overflow-hidden rounded-lg border border-border" onPaste={disabled ? undefined : onPaste}>
      <div
        className="grid items-center gap-2 border-b border-border bg-surface-subtle px-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground"
        style={{ gridTemplateColumns: gridTemplate, height: 32 }}
      >
        <span className="text-center">#</span>
        {visible.map((f) => (
          <span key={f.fieldname} className="truncate">{f.label}</span>
        ))}
        <span />
      </div>
      <div
        className="overflow-y-auto"
        style={virtualize ? { height: viewport } : undefined}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      >
        {virtualize && <div style={{ height: start * rowHeight }} />}
        {visibleRows.map((row, vi) => {
          const index = start + vi;
          return (
            <div
              key={String(row["id"] ?? index)}
              className="grid items-center gap-2 border-b border-border/60 px-2"
              style={{ gridTemplateColumns: gridTemplate, height: rowHeight }}
            >
              <span className="text-center font-mono text-[12px] text-muted-foreground">{index + 1}</span>
              {visible.map((field) => renderCell && field.fieldtype === "Link" ? (
                <span key={field.fieldname}>
                  {renderCell(field, String(row[field.fieldname] ?? ""),
                    (v) => update(index, field.fieldname, v),
                    disabled || !!field.readOnly, index)}
                </span>
              ) : (
                <Input
                  key={field.fieldname}
                  aria-label={`${field.label} dòng ${index + 1}`}
                  disabled={disabled || field.readOnly}
                  readOnly={disabled || field.readOnly}
                  className={cn("h-7 border-transparent hover:border-input focus-visible:border-input",
                    ["Decimal", "Currency", "Percent"].includes(field.fieldtype) && "text-right font-mono")}
                  value={String(row[field.fieldname] ?? "")}
                  onChange={(e) => update(index, field.fieldname, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && index === rows.length - 1 && !disabled) {
                      e.preventDefault();
                      addRow();
                    }
                  }}
                />
              ))}
              <Button
                variant="ghost" size="icon" className="size-7" disabled={disabled}
                aria-label={`Xóa dòng ${index + 1}`} onClick={() => removeRow(index)}
              >
                <Trash2 className="size-3.5 text-muted-foreground" />
              </Button>
            </div>
          );
        })}
        {virtualize && <div style={{ height: (rows.length - end) * rowHeight }} />}
        {rows.length === 0 && (
          <p className="px-4 py-6 text-center text-muted-foreground">Chưa có dòng nào. Dán từ Excel hoặc thêm dòng.</p>
        )}
      </div>
      <div
        className="grid items-center gap-2 border-t border-border bg-surface-subtle px-2"
        style={{ gridTemplateColumns: gridTemplate, height: 36 }}
      >
        <span />
        {visible.map((f) => (
          <span key={f.fieldname} className="truncate text-right font-mono text-[12px]">
            {totals?.[f.fieldname] ?? ""}
          </span>
        ))}
        <span />
      </div>
      {!disabled && (
        <div className="border-t border-border px-2 py-1.5">
          <Button variant="ghost" size="sm" onClick={addRow}>
            <Plus className="size-3.5" /> Thêm dòng
          </Button>
        </div>
      )}
    </div>
  );
}
