"use client";
import { Inbox } from "lucide-react";
import * as React from "react";
import { cn } from "../lib/utils.js";
import { Button } from "./button.js";
import { Checkbox } from "./primitives.js";
import { DataSkeleton, EmptyState, ErrorState, StatusDot } from "./shell.js";

export interface ListColumnDef {
  fieldname: string;
  label: string;
  fieldtype: string;
}
export interface ListRow {
  id: string;
  name: string;
  docstatus: number;
  data: Record<string, unknown>;
}
export interface DataListProps {
  columns: ListColumnDef[];
  rows: ListRow[];
  groupBy?: string;
  compact?: boolean;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  selected: Set<string>;
  onSelectedChange: (next: Set<string>) => void;
  onOpen: (row: ListRow) => void;
  onPeek: (row: ListRow) => void;
  emptyAction?: React.ReactNode;
}

function cellText(row: ListRow, column: ListColumnDef): string {
  const value = row.data[column.fieldname];
  if (value === null || value === undefined || value === "") return "—";
  if (column.fieldtype === "Currency" && typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value)) {
    const [int, frac] = value.split(".");
    const grouped = (int ?? "").replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    return frac ? `${grouped},${frac}` : grouped;
  }
  return String(value);
}
function statusOf(docstatus: number): "draft" | "submitted" | "cancelled" {
  return docstatus === 1 ? "submitted" : docstatus === 2 ? "cancelled" : "draft";
}

export function DataList(props: DataListProps) {
  const { columns, rows, groupBy, compact, loading, error, onRetry, selected, onSelectedChange, onOpen, onPeek } = props;
  const [focusIndex, setFocusIndex] = React.useState(0);

  if (loading) return <DataSkeleton />;
  if (error) return <ErrorState message={error} {...(onRetry ? { onRetry } : {})} />;
  if (rows.length === 0) {
    return <EmptyState icon={Inbox} title="Chưa có bản ghi nào." action={props.emptyAction} />;
  }

  const groups = new Map<string, ListRow[]>();
  for (const row of rows) {
    const key = groupBy
      ? groupBy === "docstatus"
        ? ["Nháp", "Đã ghi sổ", "Đã hủy"][row.docstatus] ?? "Khác"
        : String(row.data[groupBy] ?? "Chưa phân loại")
      : "";
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onSelectedChange(next);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "j") setFocusIndex((i) => Math.min(i + 1, rows.length - 1));
    else if (e.key === "k") setFocusIndex((i) => Math.max(i - 1, 0));
    else if (e.key === "Enter" && rows[focusIndex]) onOpen(rows[focusIndex]);
    else if (e.key === " " && rows[focusIndex]) {
      e.preventDefault();
      onPeek(rows[focusIndex]);
    } else return;
    e.preventDefault();
  };

  let flatIndex = -1;
  return (
    <div
      role="listbox"
      aria-label="Danh sách bản ghi"
      tabIndex={0}
      onKeyDown={onKeyDown}
      className="outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div
        className="grid items-center gap-3 border-b border-border px-4 text-[11px] font-medium uppercase tracking-wide text-muted-foreground"
        style={{ gridTemplateColumns: `28px minmax(240px,2.4fr) repeat(${Math.max(columns.length - 1, 0)}, minmax(84px,1fr)) 110px`, height: 32 }}
      >
        <span />
        {columns.map((c) => (
          <span key={c.fieldname} className="truncate">{c.label}</span>
        ))}
        <span>Trạng thái</span>
      </div>
      {[...groups.entries()].map(([group, groupRows]) => (
        <section key={group || "all"}>
          {groupBy ? (
            <h2 className="flex h-8 items-center gap-2 bg-surface-subtle px-4 text-[12px] font-medium">
              {group}
              <span className="rounded-full bg-accent-soft px-1.5 text-[11px] text-accent">{groupRows.length}</span>
            </h2>
          ) : null}
          {groupRows.map((row) => {
            flatIndex += 1;
            const index = flatIndex;
            const isSelected = selected.has(row.id);
            return (
              <div
                key={row.id}
                role="option"
                aria-selected={isSelected}
                data-row-name={row.name}
                onClick={() => setFocusIndex(index)}
                onDoubleClick={() => onOpen(row)}
                className={cn(
                  "group grid cursor-pointer items-center gap-3 border-b border-border/60 px-4 transition-colors duration-100 hover:bg-surface-subtle",
                  compact ? "h-7" : "h-9",
                  index === focusIndex && "bg-accent-soft/60",
                )}
                style={{ gridTemplateColumns: `28px minmax(240px,2.4fr) repeat(${Math.max(columns.length - 1, 0)}, minmax(84px,1fr)) 110px` }}
              >
                <span className={cn(!isSelected && "opacity-0 group-hover:opacity-100")} onClick={(e) => e.stopPropagation()}>
                  <Checkbox checked={isSelected} onCheckedChange={() => toggle(row.id)} label={`Chọn ${row.name}`} />
                </span>
                {columns.map((column, ci) => (
                  <span key={column.fieldname} className={cn("truncate", ci === 0 && "font-medium", column.fieldtype === "Currency" && "text-right font-mono")}>
                    {cellText(row, column)}
                    {ci === 0 && <span className="ml-2 font-mono text-[11px] text-muted-foreground">{row.name}</span>}
                  </span>
                ))}
                <StatusDot status={statusOf(row.docstatus)} />
              </div>
            );
          })}
        </section>
      ))}
      {selected.size > 0 && (
        <div className="sticky bottom-3 mx-4 flex h-9 items-center gap-3 rounded-lg border border-border bg-popover px-3 shadow-popover">
          <span>Đã chọn {selected.size} bản ghi</span>
          <Button size="sm" variant="ghost" onClick={() => onSelectedChange(new Set())}>
            Bỏ chọn
          </Button>
        </div>
      )}
    </div>
  );
}
