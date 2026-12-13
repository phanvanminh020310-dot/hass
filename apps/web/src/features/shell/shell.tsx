"use client";
import { AppShell, type NavGroup } from "@hass/ui";
import { BookOpenCheck, Building2, CalendarClock, CheckSquare, FolderTree, Home, NotebookPen, Package, Receipt, Scale, Settings, ShoppingCart, Split, Users, Wallet } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { Palette } from "./palette";
import { WorkspaceSwitcher, useWorkspaceName } from "./workspace-switcher";
import type { ReactNode } from "react";

export const NAV_GROUPS: NavGroup[] = [
  { label: "Tổng quan", items: [{ href: "/app", label: "Trang chủ", icon: Home }] },
  {
    label: "Nghiệp vụ",
    items: [
      { href: "/app/task", label: "Công việc", icon: CheckSquare, shortcut: "G T" },
      { href: "/app/customer", label: "Khách hàng", icon: Users },
      { href: "/app/item", label: "Mặt hàng", icon: Package },
      { href: "/app/asset", label: "Tài sản", icon: Building2, shortcut: "G A" },
    ],
  },
  {
    label: "Bán hàng / Mua hàng",
    items: [
      { href: "/app/sales-invoice", label: "Hóa đơn bán", icon: Receipt },
      { href: "/app/purchase-invoice", label: "Hóa đơn mua", icon: ShoppingCart },
    ],
  },
  {
    label: "Thanh toán",
    items: [
      { href: "/app/payment-entry", label: "Phiếu thu/chi", icon: Wallet },
      { href: "/app/payment-request", label: "Yêu cầu thanh toán", icon: Receipt },
      { href: "/app/payments/allocate", label: "Phân bổ thanh toán", icon: Split },
      { href: "/app/payments/aging", label: "Tuổi nợ AR/AP", icon: CalendarClock },
    ],
  },
  {
    label: "Kế toán",
    items: [
      { href: "/app/journal-entry", label: "Bút toán", icon: NotebookPen },
      { href: "/app/accounting/coa", label: "Sơ đồ tài khoản", icon: FolderTree },
      { href: "/app/accounting/general-ledger", label: "Sổ cái", icon: BookOpenCheck },
      { href: "/app/accounting/trial-balance", label: "Cân đối phát sinh", icon: Scale },
    ],
  },
  {
    label: "Hệ thống",
    items: [
      { href: "/app/settings", label: "Cài đặt", icon: Settings },
    ],
  },
];

export function Shell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const workspaceName = useWorkspaceName();
  const router = useRouter();
  if (pathname === "/login") return <>{children}</>;
  return (
    <AppShell
      workspaceName={workspaceName}
      groups={NAV_GROUPS}
      activeHref={pathname}
      onNavigate={(href) => router.push(href)}
      onOpenPalette={() => window.dispatchEvent(new CustomEvent("hass:open-palette"))}
topbarRight={<WorkspaceSwitcher />}
    >
      {children}
      <Palette />
    </AppShell>
  );
}
