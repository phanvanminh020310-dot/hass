"use client";
import { Inbox, PanelLeft, Pin, Search, type LucideIcon } from "lucide-react";
import * as React from "react";
import { cn } from "../lib/utils.js";
import { Button } from "./button.js";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  badge?: number;
  shortcut?: string;
}
export interface NavGroup {
  label: string;
  items: NavItem[];
}

export function StatusDot({ status }: { status: "draft" | "submitted" | "cancelled" | "pending" | "processing" }) {
  const map = {
    draft: ["bg-muted-foreground", "Nháp"],
    submitted: ["bg-success", "Đã ghi sổ"],
    cancelled: ["bg-danger", "Đã hủy"],
    pending: ["bg-warning", "Chờ duyệt"],
    processing: ["bg-accent", "Đang xử lý"],
  } as const;
  const [color, label] = map[status];
  return (
    <span className="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground">
      <span aria-hidden className={cn("size-2 rounded-full", color)} />
      {label}
    </span>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: React.ReactNode }) {
  return (
    <div className="flex h-12 items-center justify-between gap-3 border-b border-border px-4">
      <div className="flex min-w-0 items-baseline gap-2">
        <h1 className="truncate text-[15px] font-semibold tracking-[-0.01em]">{title}</h1>
        {description ? <p className="truncate text-muted-foreground">{description}</p> : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">{actions}</div>
    </div>
  );
}

export function DataSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div aria-label="Đang tải" className="animate-pulse px-4 py-2 motion-reduce:animate-none">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex h-9 items-center gap-3 border-b border-border/60">
          <div className="h-3 w-40 rounded bg-muted" />
          <div className="h-3 w-24 rounded bg-muted" />
          <div className="ml-auto h-3 w-16 rounded bg-muted" />
        </div>
      ))}
    </div>
  );
}

export function EmptyState({ icon: Icon, title, action }: { icon: LucideIcon; title: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 px-4 py-16 text-center">
      <div className="flex size-10 items-center justify-center rounded-lg bg-surface-subtle text-muted-foreground">
        <Icon className="size-5" />
      </div>
      <p className="text-muted-foreground">{title}</p>
      {action}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center gap-3 px-4 py-16 text-center">
      <p className="text-danger">{message}</p>
      {onRetry ? (
        <Button variant="outline" size="sm" onClick={onRetry}>
          Thử lại
        </Button>
      ) : null}
    </div>
  );
}

export interface AppShellProps {
  workspaceName: string;
  groups: NavGroup[];
  activeHref: string;
  onNavigate: (href: string) => void;
  onOpenPalette?: () => void;
  topbarRight?: React.ReactNode;
  children: React.ReactNode;
}

export function AppShell({ workspaceName, groups, activeHref, onNavigate, onOpenPalette, topbarRight, children }: AppShellProps) {
  const [collapsed, setCollapsed] = React.useState(false);
  const [pinned, setPinned] = React.useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem("hass:pinned-nav") ?? "[]") as string[];
    } catch {
      return [];
    }
  });
  const togglePin = (href: string) =>
    setPinned((prev) => {
      const next = prev.includes(href) ? prev.filter((h) => h !== href) : [...prev, href];
      localStorage.setItem("hass:pinned-nav", JSON.stringify(next));
      return next;
    });
  const allItems = groups.flatMap((g) => g.items);
  const pinnedItems = allItems.filter((i) => pinned.includes(i.href));

  const renderItem = (item: NavItem) => {
    const Icon = item.icon;
    const active = activeHref === item.href || (item.href !== "/app" && activeHref.startsWith(`${item.href}/`));
    return (
      <div key={item.href} className="group relative flex items-center">
        <a
          href={item.href}
          aria-current={active ? "page" : undefined}
          title={collapsed ? item.label : undefined}
          onClick={(e) => {
            e.preventDefault();
            onNavigate(item.href);
          }}
          className={cn(
            "flex h-7 flex-1 items-center gap-2 rounded-md px-2 text-[13px] transition-colors duration-100 hover:bg-accent-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            active ? "bg-accent-soft font-medium text-foreground" : "text-muted-foreground",
            collapsed && "justify-center px-0",
          )}
        >
          <Icon className="size-4 shrink-0" />
          {!collapsed && <span className="flex-1 truncate">{item.label}</span>}
          {!collapsed && item.badge ? (
            <span className="rounded-full bg-accent-soft px-1.5 text-[11px] text-accent">{item.badge}</span>
          ) : null}
        </a>
        {!collapsed && (
          <button
            type="button"
            aria-label={`Ghim ${item.label}`}
            onClick={() => togglePin(item.href)}
            className="absolute right-1 hidden size-5 items-center justify-center rounded text-muted-foreground hover:text-foreground group-hover:flex"
          >
            <Pin className={cn("size-3", pinned.includes(item.href) && "fill-current text-accent")} />
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="flex min-h-screen bg-background text-foreground">
      <aside
        aria-label="Điều hướng chính"
        className={cn(
          "flex shrink-0 flex-col border-r border-border bg-sidebar transition-[width] duration-200 motion-reduce:transition-none",
          collapsed ? "w-14" : "w-[232px]",
        )}
      >
        <div className="flex h-12 items-center gap-2 px-3">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-accent text-[12px] font-semibold text-white">H</span>
          {!collapsed && <span className="flex-1 truncate font-medium">{workspaceName}</span>}
          <Button variant="ghost" size="icon" className="size-7" aria-label="Thu gọn thanh bên" onClick={() => setCollapsed((v) => !v)}>
            <PanelLeft className="size-4" />
          </Button>
        </div>
        <div className="px-2 pb-2">
          <button
            type="button"
            onClick={onOpenPalette}
            className={cn(
              "flex h-7 w-full items-center gap-2 rounded-md border border-border bg-background px-2 text-muted-foreground transition-colors duration-100 hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              collapsed && "justify-center px-0",
            )}
          >
            <Search className="size-3.5" />
            {!collapsed && (
              <>
                <span className="flex-1 text-left">Tìm kiếm…</span>
                <kbd className="font-mono text-[11px]">⌘K</kbd>
              </>
            )}
          </button>
        </div>
        <nav className="flex-1 space-y-4 overflow-y-auto px-2 pb-3">
          {pinnedItems.length > 0 && (
            <div>
              {!collapsed && <p className="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Đã ghim</p>}
              {pinnedItems.map(renderItem)}
            </div>
          )}
          {groups.map((group) => (
            <div key={group.label}>
              {!collapsed && <p className="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{group.label}</p>}
              {group.items.map(renderItem)}
            </div>
          ))}
        </nav>
        <div className="border-t border-border px-2 py-2">
          {renderItem({ href: "/app/inbox", label: "Hộp thư việc", icon: Inbox })}
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 items-center justify-end gap-2 border-b border-border px-4">{topbarRight}</header>
        <main className="min-w-0 flex-1 animate-[pagefade_160ms_ease-out] motion-reduce:animate-none">{children}</main>
      </div>
      <style>{`@keyframes pagefade{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}`}</style>
    </div>
  );
}
