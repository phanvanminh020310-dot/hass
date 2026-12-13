"use client";
import { Button, Select } from "@hass/ui";
import { Moon, Sun } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { apiFetch, getToken, setToken } from "../../lib/api";

interface Workspace {
  tenantName: string;
  companies: { id: string; name: string; abbr: string }[];
  sites: { id: string; companyId: string; name: string }[];
}

export function useWorkspaceName(): string {
  const [name, setName] = useState("Hass ERP");
  useEffect(() => {
    const stored = localStorage.getItem("hass:tenant-name");
    if (stored) setName(stored);
  }, []);
  return name;
}

export function WorkspaceSwitcher() {
  const router = useRouter();
  const pathname = usePathname();
  const [company, setCompany] = useState("");
  const [site, setSite] = useState("");
  const workspace = useQuery({
    queryKey: ["workspace"],
    enabled: typeof window !== "undefined" && !!getToken(),
    queryFn: async () => (await apiFetch<Workspace>("/me/workspace")).data,
  });

  useEffect(() => {
    setCompany(localStorage.getItem("hass:company") ?? "");
    setSite(localStorage.getItem("hass:site") ?? "");
  }, []);
  useEffect(() => {
    if (workspace.data?.tenantName) localStorage.setItem("hass:tenant-name", workspace.data.tenantName);
  }, [workspace.data]);

  if (!getToken()) {
    return (
      <Button variant="ghost" size="sm" onClick={() => router.push("/login")}>
        Đăng nhập
      </Button>
    );
  }
  const sites = (workspace.data?.sites ?? []).filter(
    (s) => !company || workspace.data?.companies.find((c) => c.name === company)?.id === s.companyId,
  );
  const applyFilter = (nextCompany: string, nextSite: string) => {
    localStorage.setItem("hass:company", nextCompany);
    localStorage.setItem("hass:site", nextSite);
    const params = new URLSearchParams(window.location.search);
    if (nextCompany) params.set("company", nextCompany);
    else params.delete("company");
    if (nextSite) params.set("site", nextSite);
    else params.delete("site");
    router.push(`${pathname}?${params.toString()}`);
  };
  return (
    <div className="flex items-center gap-2">
      <span className="hidden text-muted-foreground lg:inline">{workspace.data?.tenantName ?? ""}</span>
      <div className="w-44">
        <Select
          ariaLabel="Lọc theo công ty"
          value={company || "all"}
          onValueChange={(v) => {
            const next = v === "all" ? "" : v;
            setCompany(next);
            setSite("");
            applyFilter(next, "");
          }}
          options={[
            { value: "all", label: "Mọi công ty" },
            ...(workspace.data?.companies ?? []).map((c) => ({ value: c.name, label: c.name })),
          ]}
        />
      </div>
      <div className="w-44">
        <Select
          ariaLabel="Lọc theo chi nhánh"
          value={site || "all"}
          onValueChange={(v) => {
            const next = v === "all" ? "" : v;
            setSite(next);
            applyFilter(company, next);
          }}
          options={[
            { value: "all", label: "Mọi chi nhánh" },
            ...sites.map((s) => ({ value: s.name, label: s.name })),
          ]}
        />
      </div>
      <Button
        variant="ghost"
        size="icon"
        className="size-8"
        aria-label="Chuyển chế độ sáng/tối"
        onClick={() => {
          const dark = document.documentElement.classList.toggle("dark");
          localStorage.setItem("hass:theme", dark ? "dark" : "light");
        }}
      >
        <Moon className="size-4 dark:hidden" />
        <Sun className="hidden size-4 dark:block" />
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => {
          setToken(null);
          router.push("/login");
        }}
      >
        Đăng xuất
      </Button>
    </div>
  );
}
