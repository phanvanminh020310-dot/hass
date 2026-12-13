"use client";
import * as Dialog from "@radix-ui/react-dialog";
import { Command as Cmdk } from "cmdk";
import { Search, type LucideIcon } from "lucide-react";
import * as React from "react";
import { cn } from "../lib/utils.js";
import { Button } from "./button.js";

export interface PaletteItem {
  id: string;
  label: string;
  group: string;
  icon?: LucideIcon;
  shortcut?: string;
  /** Chuỗi phụ để cmdk khớp (vd bản ghi tìm không dấu từ server). */
  keywords?: string;
  onSelect: () => void;
}

export function CommandPalette({ open, onOpenChange, items, onQueryChange }: { open: boolean; onOpenChange: (v: boolean) => void; items: PaletteItem[]; onQueryChange?: (query: string) => void }) {
  const groups = [...new Set(items.map((i) => i.group))];
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/30 data-[state=open]:animate-in data-[state=open]:fade-in-0 motion-reduce:animate-none" />
        <Dialog.Content
          aria-label="Bảng lệnh"
          className="fixed left-1/2 top-[18%] w-[min(560px,92vw)] -translate-x-1/2 overflow-hidden rounded-lg border border-border bg-popover shadow-popover duration-140 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.98] motion-reduce:animate-none"
        >
          <Dialog.Title className="sr-only">Bảng lệnh</Dialog.Title>
          <Cmdk label="Bảng lệnh" className="flex flex-col">
            <div className="flex items-center gap-2 border-b border-border px-3">
              <Search className="size-4 text-muted-foreground" />
              <Cmdk.Input
                autoFocus
                {...(onQueryChange ? { onValueChange: onQueryChange } : {})}
                placeholder="Tìm trang, tạo mới, hành động…"
                className="h-11 flex-1 bg-transparent text-[14px] outline-none placeholder:text-muted-foreground"
              />
              <kbd className="rounded border border-border px-1 font-mono text-[11px] text-muted-foreground">esc</kbd>
            </div>
            <Cmdk.List className="max-h-[320px] overflow-y-auto p-1.5">
              <Cmdk.Empty className="px-3 py-8 text-center text-muted-foreground">Không tìm thấy lệnh phù hợp.</Cmdk.Empty>
              {groups.map((group) => (
                <Cmdk.Group
                  key={group}
                  heading={group}
                  className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wide [&_[cmdk-group-heading]]:text-muted-foreground"
                >
                  {items.filter((i) => i.group === group).map((item) => {
                    const Icon = item.icon;
                    return (
                      <Cmdk.Item
                        key={item.id}
                        value={`${item.group} ${item.label} ${item.keywords ?? ""}`}
                        onSelect={() => {
                          onOpenChange(false);
                          item.onSelect();
                        }}
                        className={cn(
                          "flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-[13px] data-[selected=true]:bg-accent-soft",
                        )}
                      >
                        {Icon ? <Icon className="size-4 text-muted-foreground" /> : null}
                        <span className="flex-1">{item.label}</span>
                        {item.shortcut ? <kbd className="font-mono text-[11px] text-muted-foreground">{item.shortcut}</kbd> : null}
                      </Cmdk.Item>
                    );
                  })}
                </Cmdk.Group>
              ))}
            </Cmdk.List>
          </Cmdk>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const SHORTCUTS: [string, string][] = [
  ["⌘K", "Mở bảng lệnh"],
  ["/", "Tìm kiếm"],
  ["C", "Tạo mới"],
  ["G rồi A", "Tới Tài sản"],
  ["G rồi T", "Tới Công việc"],
  ["J / K", "Lên / xuống trong danh sách"],
  ["Enter", "Mở bản ghi"],
  ["Space", "Xem nhanh (peek)"],
  ["E", "Sửa"],
  ["⌘S", "Lưu"],
  ["⌘Enter", "Ghi sổ (có xác nhận)"],
  ["Esc", "Đóng"],
  ["?", "Bảng phím tắt này"],
];

export function ShortcutHelp({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/30 motion-reduce:animate-none" />
        <Dialog.Content
          aria-label="Phím tắt"
          className="fixed left-1/2 top-1/2 w-[min(420px,92vw)] -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-popover p-4 shadow-popover duration-140 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.98] motion-reduce:animate-none"
        >
          <Dialog.Title className="pb-3 text-[15px] font-semibold">Phím tắt</Dialog.Title>
          <dl className="space-y-1">
            {SHORTCUTS.map(([key, label]) => (
              <div key={key} className="flex h-7 items-center justify-between">
                <dt className="text-muted-foreground">{label}</dt>
                <dd>
                  <kbd className="rounded border border-border bg-surface-subtle px-1.5 py-0.5 font-mono text-[11px]">{key}</kbd>
                </dd>
              </div>
            ))}
          </dl>
          <div className="flex justify-end pt-3">
            <Button size="sm" variant="outline" onClick={() => onOpenChange(false)}>
              Đóng
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
