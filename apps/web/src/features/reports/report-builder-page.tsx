"use client";
import { Button, DataSkeleton, EmptyState, ErrorState, Input, PageHeader, ReportTable, Select } from "@hass/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BarChart3 } from "lucide-react";
import { useState } from "react";
import { apiFetch, ApiClientError, getToken } from "../../lib/api";
import { formatMoney } from "../accounting/shared";

interface ReportConfig {
  doctype: string; columns: string[];
  filters?: { field: string; op: string; value: string }[];
  groupBy?: string; sumField?: string;
}
interface ReportResult {
  columns: string[]; rows: Record<string, string>[];
  groups: { key: string; count: number; sum: string }[];
}
interface ReportView { id: string; name: string; doctype: string; config: ReportConfig; isShared: boolean }

/** M9-T02: report builder — chọn cột/lọc/nhóm, lưu view phía server, xuất CSV. */
export function ReportBuilderPage() {
  const queryClient = useQueryClient();
  const [doctype, setDoctype] = useState("Sales Invoice");
  const [columnsText, setColumnsText] = useState("name, customer, grand_total, status");
  const [filterField, setFilterField] = useState("");
  const [filterValue, setFilterValue] = useState("");
  const [groupBy, setGroupBy] = useState("");
  const [sumField, setSumField] = useState("");
  const [viewName, setViewName] = useState("");
  const [result, setResult] = useState<ReportResult | null>(null);
  const [error, setError] = useState("");

  const meta = useQuery({
    queryKey: ["meta-list"],
    queryFn: async () => (await apiFetch<{ name: string; module: string }[]>("/api/meta")).data,
  });
  const views = useQuery({
    queryKey: ["report-views"],
    queryFn: async () => (await apiFetch<ReportView[]>("/api/reports/views")).data,
  });

  const config = (): ReportConfig => ({
    doctype,
    columns: columnsText.split(",").map((c) => c.trim()).filter(Boolean),
    ...(filterField && filterValue
      ? { filters: [{ field: filterField.trim(), op: "eq", value: filterValue }] } : {}),
    ...(groupBy.trim() ? { groupBy: groupBy.trim() } : {}),
    ...(sumField.trim() ? { sumField: sumField.trim() } : {}),
  });

  const run = useMutation({
    mutationFn: async (cfg: ReportConfig) =>
      (await apiFetch<ReportResult>("/api/reports/run", {
        method: "POST", body: JSON.stringify(cfg),
      })).data,
    onSuccess: (data) => { setResult(data); setError(""); },
    onError: (e) => setError((e as ApiClientError).message),
  });
  const save = useMutation({
    mutationFn: async () => (await apiFetch<ReportView>("/api/reports/views", {
      method: "POST", body: JSON.stringify({ name: viewName, config: config() }),
    })).data,
    onSuccess: () => { setViewName(""); void queryClient.invalidateQueries({ queryKey: ["report-views"] }); },
    onError: (e) => setError((e as ApiClientError).message),
  });
  const remove = useMutation({
    mutationFn: async (id: string) => apiFetch(`/api/reports/views/${id}`, { method: "DELETE" }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["report-views"] }),
  });

  const applyView = (view: ReportView) => {
    setDoctype(view.config.doctype);
    setColumnsText(view.config.columns.join(", "));
    setGroupBy(view.config.groupBy ?? "");
    setSumField(view.config.sumField ?? "");
    const f = view.config.filters?.[0];
    setFilterField(f?.field ?? ""); setFilterValue(f?.value ?? "");
    run.mutate(view.config);
  };
  const exportCsv = async () => {
    try {
      const base = ((await (await fetch("/api/config")).json()) as { apiUrl: string }).apiUrl;
      const res = await fetch(`${base}/api/reports/export`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${getToken() ?? ""}` },
        body: JSON.stringify(config()),
      });
      if (!res.ok) throw new Error("Xuất CSV thất bại (kiểm tra quyền export)");
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url; a.download = "bao-cao.csv"; a.click();
      URL.revokeObjectURL(url);
    } catch (e) { setError(e instanceof Error ? e.message : "Xuất CSV thất bại"); }
  };

  return (
    <>
      <PageHeader title="Báo cáo tùy biến" description="Chọn cột, lọc, nhóm và lưu view trên máy chủ; tổng hợp do máy chủ tính" />
      <div className="space-y-3 px-4 py-4">
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-56">
            <Select ariaLabel="Loại chứng từ" value={doctype} onValueChange={setDoctype}
              options={(meta.data ?? []).map((d) => ({ value: d.name, label: d.name }))} />
          </div>
          <Input aria-label="Cột hiển thị" className="w-80" value={columnsText}
            onChange={(e) => setColumnsText(e.target.value)} placeholder="name, customer, grand_total" />
          <Input aria-label="Trường lọc" className="w-36" value={filterField}
            onChange={(e) => setFilterField(e.target.value)} placeholder="Trường lọc" />
          <Input aria-label="Giá trị lọc" className="w-36" value={filterValue}
            onChange={(e) => setFilterValue(e.target.value)} placeholder="Giá trị" />
          <Input aria-label="Nhóm theo" className="w-36" value={groupBy}
            onChange={(e) => setGroupBy(e.target.value)} placeholder="Nhóm theo" />
          <Input aria-label="Cộng trường" className="w-36" value={sumField}
            onChange={(e) => setSumField(e.target.value)} placeholder="Cộng trường tiền" />
          <Button size="sm" onClick={() => run.mutate(config())} disabled={run.isPending}>Chạy báo cáo</Button>
          <Button size="sm" variant="outline" onClick={() => void exportCsv()}>Xuất CSV</Button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input aria-label="Tên view" className="w-56" value={viewName}
            onChange={(e) => setViewName(e.target.value)} placeholder="Tên view để lưu" />
          <Button size="sm" variant="outline" disabled={!viewName.trim() || save.isPending}
            onClick={() => save.mutate()}>Lưu view</Button>
          {(views.data ?? []).map((view) => (
            <span key={view.id} className="flex items-center gap-1">
              <Button size="sm" variant="ghost" onClick={() => applyView(view)}>{view.name}</Button>
              <Button size="sm" variant="ghost" aria-label={`Xóa view ${view.name}`}
                onClick={() => remove.mutate(view.id)}>×</Button>
            </span>
          ))}
        </div>
        {error ? <ErrorState message={error} onRetry={() => run.mutate(config())} />
          : run.isPending ? <DataSkeleton />
          : !result ? <EmptyState icon={BarChart3}
              title="Chọn cột rồi nhấn Chạy báo cáo, hoặc mở một view đã lưu." />
          : result.rows.length === 0 ? <EmptyState icon={BarChart3}
              title="Không có bản ghi nào khớp điều kiện lọc." />
          : (
            <>
              {result.groups.length > 0 && (
                <div className="pb-4">
                  <h2 className="pb-1 text-[14px] font-semibold">Tổng hợp theo nhóm</h2>
                  <ReportTable label="Tổng hợp theo nhóm">
                    <thead><tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                      <th className="px-2 py-1.5">Nhóm</th>
                      <th className="px-2 py-1.5 text-right">Số bản ghi</th>
                      <th className="px-2 py-1.5 text-right">Tổng</th></tr></thead>
                    <tbody>
                      {result.groups.map((g) => (
                        <tr key={g.key} className="border-b border-border/60 hover:bg-surface-subtle">
                          <td className="px-2 py-1.5">{g.key || "—"}</td>
                          <td className="px-2 py-1.5 text-right font-mono text-[12px]">{g.count}</td>
                          <td className="px-2 py-1.5 text-right font-mono text-[12px]">{formatMoney(g.sum)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </ReportTable>
                </div>
              )}
              <ReportTable label="Kết quả báo cáo">
                <thead><tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                  {result.columns.map((c) => <th key={c} className="px-2 py-1.5">{c}</th>)}
                </tr></thead>
                <tbody>
                  {result.rows.map((row, i) => (
                    <tr key={i} className="border-b border-border/60 hover:bg-surface-subtle">
                      {result.columns.map((c) => (
                        <td key={c} className="px-2 py-1.5 font-mono text-[12px]">{row[c] ?? ""}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </ReportTable>
            </>
          )}
      </div>
    </>
  );
}
