"use client";
import { AppShell, type NavGroup } from "@hass/ui";
import { BookOpenCheck, Building2, CalendarClock, CheckSquare, FolderTree, Home, NotebookPen, Package, Receipt, Scale, Settings, ShoppingCart, Split, Users, Wallet, Warehouse, Boxes, ClipboardList, Landmark } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { Palette } from "./palette";
import { NotificationBell } from "../inbox/inbox";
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
    label: "Bán hàng",
    items: [
      { href: "/app/lead", label: "Khách tiềm năng", icon: Users },
      { href: "/app/opportunity", label: "Cơ hội bán hàng", icon: ShoppingCart },
      { href: "/app/quotation", label: "Báo giá bán", icon: Receipt },
      { href: "/app/sales-order", label: "Đơn bán hàng", icon: ShoppingCart },
      { href: "/app/delivery-note", label: "Phiếu xuất giao", icon: Package },
      { href: "/app/sales-invoice", label: "Hóa đơn bán", icon: Receipt },
      { href: "/app/pos-invoice", label: "Bán tại quầy (POS)", icon: ShoppingCart },
      { href: "/app/pos-closing-entry", label: "Đóng ca POS", icon: ClipboardList },
    ],
  },
  {
    label: "Mua hàng",
    items: [
      { href: "/app/request-for-quotation", label: "Yêu cầu báo giá", icon: ClipboardList },
      { href: "/app/supplier-quotation", label: "Báo giá NCC", icon: Receipt },
      { href: "/app/purchase-order", label: "Đơn mua hàng", icon: ShoppingCart },
      { href: "/app/purchase-receipt", label: "Phiếu nhập mua", icon: Package },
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
    label: "Kho",
    items: [
      { href: "/app/stock-entry", label: "Phiếu kho", icon: Warehouse },
      { href: "/app/purchase-receipt", label: "Phiếu nhập mua", icon: Package },
      { href: "/app/delivery-note", label: "Phiếu xuất giao", icon: Package },
      { href: "/app/stock-reconciliation", label: "Kiểm kê kho", icon: ClipboardList },
      { href: "/app/material-request", label: "Yêu cầu vật tư", icon: ClipboardList },
      { href: "/app/stock/bins", label: "Tồn kho theo kho", icon: Boxes },
      { href: "/app/stock/reports", label: "Báo cáo kho", icon: ClipboardList },
    ],
  },
  {
    label: "Kế toán",
    items: [
      { href: "/app/journal-entry", label: "Bút toán", icon: NotebookPen },
      { href: "/app/accounting/coa", label: "Sơ đồ tài khoản", icon: FolderTree },
      { href: "/app/accounting/general-ledger", label: "Sổ cái", icon: BookOpenCheck },
      { href: "/app/accounting/trial-balance", label: "Cân đối phát sinh", icon: Scale },
      { href: "/app/accounting/financial-reports", label: "Báo cáo tài chính", icon: BookOpenCheck },
      { href: "/app/reports", label: "Báo cáo tùy biến", icon: ClipboardList },
      { href: "/app/import", label: "Nhập dữ liệu", icon: ClipboardList },
      { href: "/app/accounting/localization", label: "Localization VN", icon: Landmark },
    ],
  },
  {
    label: "Tài sản cố định",
    items: [
      { href: "/app/asset", label: "Tài sản", icon: Building2, shortcut: "G A" },
      { href: "/app/asset-category", label: "Nhóm tài sản", icon: FolderTree },
      { href: "/app/asset-movement", label: "Điều chuyển", icon: Split },
      { href: "/app/asset-maintenance", label: "Bảo trì", icon: CalendarClock },
      { href: "/app/asset-repair", label: "Sửa chữa", icon: NotebookPen },
      { href: "/app/asset-disposal", label: "Thanh lý", icon: Receipt },
      { href: "/app/asset-stocktake", label: "Kiểm kê tài sản", icon: ClipboardList },
      { href: "/app/asset-handover", label: "Bàn giao tài sản", icon: CheckSquare },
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
topbarRight={(
        <div className="flex items-center gap-1">
          <NotificationBell />
          <WorkspaceSwitcher />
        </div>
      )}
    >
      {children}
      <Palette />
    </AppShell>
  );
}
