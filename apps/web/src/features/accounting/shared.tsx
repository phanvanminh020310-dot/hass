"use client";
import { Select } from "@hass/ui";
import { formatNumberVN } from "@hass/core/format";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { apiFetch, getToken } from "../../lib/api";

export interface CompanyOption { id: string; name: string; abbr: string }
export function useCompanySelection(): {
  companies: CompanyOption[]; companyId: string; setCompanyId: (id: string) => void; isLoading: boolean;
} {
  const [companyId, setCompanyId] = useState("");
  const workspace = useQuery({
    queryKey: ["workspace"],
    enabled: typeof window !== "undefined" && !!getToken(),
    queryFn: async () =>
      (await apiFetch<{ companies: CompanyOption[] }>("/me/workspace")).data,
  });
  const companies = workspace.data?.companies ?? [];
  useEffect(() => {
    if (companyId || companies.length === 0) return;
    const storedId = localStorage.getItem("hass:company-id") ?? "";
    const storedName = localStorage.getItem("hass:company") ?? "";
    const match = companies.find((c) => c.id === storedId)
      ?? companies.find((c) => c.name === storedName) ?? companies[0];
    if (match) setCompanyId(match.id);
  }, [companies, companyId]);
  const selectCompany = (id: string) => {
    localStorage.setItem("hass:company-id", id);
    const found = companies.find((c) => c.id === id);
    if (found) localStorage.setItem("hass:company", found.name);
    setCompanyId(id);
  };
  return { companies, companyId, setCompanyId: selectCompany, isLoading: workspace.isLoading };
}

export function CompanySelect({ companies, companyId, onChange }: {
  companies: CompanyOption[]; companyId: string; onChange: (id: string) => void;
}) {
  return (
    <div className="w-64">
      <Select ariaLabel="Công ty" value={companyId} onValueChange={onChange}
        options={companies.map((c) => ({ value: c.id, label: c.name }))} />
    </div>
  );
}

/** Chỉ định dạng hiển thị từ chuỗi decimal server trả; không tính tiền ở frontend (P1). */
export function formatMoney(value: string): string {
  // Định dạng vi-VN từ @hass/core trên chuỗi Decimal, không qua float (P3).
  try {
    if (formatNumberVN(value, 2) === "0,00") return "—";
    return formatNumberVN(value, 2);
  } catch { return "—"; }
}
