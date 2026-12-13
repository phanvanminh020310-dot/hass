"use client";
import { Button, Checkbox, DataSkeleton, EmptyState, ErrorState, Input, PageHeader, Select } from "@hass/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderTree, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { apiFetch, ApiClientError } from "../../lib/api";
import { CompanySelect, useCompanySelection } from "./shared";

interface Account {
  id: string; accountNumber: string; name: string; parentId: string | null;
  path: string; rootType: string; accountType: string | null; isGroup: boolean;
}
const ROOT_LABEL: Record<string, string> = {
  Asset: "Tài sản", Liability: "Nợ phải trả", Equity: "Vốn chủ sở hữu",
  Income: "Doanh thu", Expense: "Chi phí",
};

export function CoaPage() {
  const { companies, companyId, setCompanyId } = useCompanySelection();
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ accountNumber: "", name: "", rootType: "Asset", parentId: "", isGroup: false });
  const accounts = useQuery({
    queryKey: ["coa", companyId],
    enabled: !!companyId,
    queryFn: async () =>
      (await apiFetch<Account[]>(`/api/accounting/accounts?companyId=${companyId}`)).data,
  });
  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ["coa", companyId] });
  const create = useMutation({
    mutationFn: async () => apiFetch("/api/accounting/accounts", {
      method: "POST",
      body: JSON.stringify({ companyId, accountNumber: form.accountNumber, name: form.name,
        rootType: form.rootType, isGroup: form.isGroup,
        ...(form.parentId ? { parentId: form.parentId } : {}) }),
    }),
    onSuccess: () => { toast.success("Đã thêm tài khoản"); setForm({ ...form, accountNumber: "", name: "" }); invalidate(); },
    onError: (e) => toast.error(e instanceof ApiClientError ? e.message : "Thêm tài khoản thất bại"),
  });
  const template = useMutation({
    mutationFn: async () => apiFetch<{ created: number }>("/api/accounting/accounts/template", {
      method: "POST", body: JSON.stringify({ companyId }),
    }),
    onSuccess: (res) => { toast.success(`Đã áp mẫu sơ đồ tài khoản (${res.data.created} tài khoản mới)`); invalidate(); },
    onError: (e) => toast.error(e instanceof ApiClientError ? e.message : "Áp mẫu thất bại"),
  });

  return (
    <>
      <PageHeader title="Sơ đồ tài khoản" description="Cây tài khoản theo công ty (ltree), tài khoản tổng hợp không ghi sổ trực tiếp"
        actions={<>
          <CompanySelect companies={companies} companyId={companyId} onChange={setCompanyId} />
          <Button variant="outline" size="sm" disabled={!companyId || template.isPending}
            onClick={() => template.mutate()}>
            <FolderTree className="size-3.5" /> Áp mẫu COA
          </Button>
        </>} />
      <div className="grid grid-cols-1 gap-6 px-4 py-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <section aria-label="Danh sách tài khoản">
          {accounts.isLoading || !companyId ? <DataSkeleton />
            : accounts.isError ? (
              <ErrorState message={(accounts.error as ApiClientError).message}
                onRetry={() => void accounts.refetch()} />)
            : (accounts.data ?? []).length === 0 ? (
              <EmptyState icon={FolderTree} title="Chưa có tài khoản nào. Áp mẫu sơ đồ tài khoản hoặc thêm tài khoản đầu tiên."
                action={<Button size="sm" onClick={() => template.mutate()}>Áp mẫu COA</Button>} />)
            : (
              <ul className="divide-y divide-border/60">
                {(accounts.data ?? []).map((account) => {
                  const depth = account.path.split(".").length - 1;
                  return (
                    <li key={account.id} className="flex h-9 items-center gap-3 hover:bg-surface-subtle"
                      style={{ paddingLeft: 8 + depth * 20 }}>
                      <span className="w-16 font-mono text-[12px] text-muted-foreground">{account.accountNumber}</span>
                      <span className={account.isGroup ? "font-semibold" : ""}>{account.name}</span>
                      <span className="ml-auto text-[12px] text-muted-foreground">
                        {ROOT_LABEL[account.rootType] ?? account.rootType}
                        {account.accountType ? ` · ${account.accountType}` : ""}
                        {account.isGroup ? " · Tổng hợp" : ""}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
        </section>
        <aside className="space-y-3 rounded-lg border border-border p-3" aria-label="Thêm tài khoản">
          <h2 className="text-[13px] font-semibold">Thêm tài khoản</h2>
          <Input aria-label="Mã tài khoản" placeholder="Mã (ví dụ 6421)" value={form.accountNumber}
            onChange={(e) => setForm({ ...form, accountNumber: e.target.value })} />
          <Input aria-label="Tên tài khoản" placeholder="Tên tài khoản" value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <Select ariaLabel="Loại gốc" value={form.rootType}
            onValueChange={(v) => setForm({ ...form, rootType: v })}
            options={Object.entries(ROOT_LABEL).map(([value, label]) => ({ value, label }))} />
          <Select ariaLabel="Tài khoản cha" value={form.parentId || "none"}
            onValueChange={(v) => setForm({ ...form, parentId: v === "none" ? "" : v })}
            options={[{ value: "none", label: "Không có cha (gốc)" },
              ...(accounts.data ?? []).filter((a) => a.isGroup)
                .map((a) => ({ value: a.id, label: `${a.accountNumber} - ${a.name}` }))]} />
          <div className="flex items-center gap-2 text-[13px]">
            <Checkbox checked={form.isGroup} label="Tài khoản tổng hợp"
              onCheckedChange={(v) => setForm({ ...form, isGroup: v })} />
            <span>Tài khoản tổng hợp</span>
          </div>
          <Button size="sm" disabled={!companyId || !form.accountNumber || !form.name || create.isPending}
            onClick={() => create.mutate()}>
            <Plus className="size-3.5" /> Thêm tài khoản
          </Button>
        </aside>
      </div>
    </>
  );
}
