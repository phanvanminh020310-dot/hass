"use client";
import { EmptyState, PageHeader } from "@hass/ui";
import { Home } from "lucide-react";

export default function AppHomePage() {
  return (
    <>
      <PageHeader title="Trang chủ" description="Tổng quan doanh nghiệp" />
      <EmptyState icon={Home} title="Chọn một mục ở thanh bên hoặc nhấn ⌘K để bắt đầu." />
    </>
  );
}
