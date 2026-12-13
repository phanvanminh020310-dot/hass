"use client";
import { AppShell, type NavGroup } from "@hass/ui";
import { Building2, CheckSquare, Home, Package, Settings, Users, Wallet } from "lucide-react";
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
    label: "Hệ thống",
    items: [
      { href: "/app/accounting", label: "Kế toán", icon: Wallet },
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
