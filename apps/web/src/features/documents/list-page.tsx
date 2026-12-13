"use client";
import { Button, DataList, ErrorState, Input, PageHeader, PeekPanel, Select, StatusDot, type ListRow } from "@hass/ui";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { CalendarDays, Columns3, List, Plus, SlidersHorizontal, X } from "lucide-react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { parseAsString, useQueryState } from "nuqs";
import { useMemo, useState } from "react";
import { apiFetch, ApiClientError } from "../../lib/api";
import { slugForDoctype, type DocRecord, type MetaResponse } from "../../lib/types";

export function ListPage({ doctype }: { doctype: string }) {
  const router = useRouter();
  const [search, setSearch] = useQueryState("q", parseAsString.withDefault(""));
  const [groupBy, setGroupBy] = useQueryState("group", parseAsString.withDefault("status"));
  const [sort, setSort] = useQueryState("sort", parseAsString.withDefault(""));
  const [compact, setCompact] = useQueryState("compact", parseAsString.withDefault(""));
  const [statusFilter, setStatusFilter] = useQueryState("status", parseAsString.withDefault(""));
  const [companyFilter] = useQueryState("company", parseAsString.withDefault(""));
  const [siteFilter] = useQueryState("site", parseAsString.withDefault(""));
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showDisplay, setShowDisplay] = useState(false);
  const [view, setView] = useQueryState("view", parseAsString.withDefault("list"));
  const [savedViews, setSavedViews] = useState<{ name: string; query: string }[]>(() => {
    try { return JSON.parse(localStorage.getItem(`hass:views:${doctype}`) ?? "[]") as { name: string; query: string }[]; }
    catch { return []; }
  });
  const [peek, setPeek] = useState<ListRow | null>(null);

  const meta = useQuery({
    queryKey: ["meta", doctype],
    queryFn: async () => (await apiFetch<MetaResponse>(`/api/meta/${encodeURIComponent(doctype)}`)).data,
  });

  const filters = useMemo(
    () => [
      ...(statusFilter ? [{ field: "status", op: "eq", value: statusFilter }] : []),
      ...(companyFilter ? [{ field: "company", op: "eq", value: companyFilter }] : []),
      ...(siteFilter ? [{ field: "site", op: "eq", value: siteFilter }] : []),
    ],
    [statusFilter, companyFilter, siteFilter],
  );

  const list = useInfiniteQuery({
    queryKey: ["list", doctype, search, sort, statusFilter, companyFilter, siteFilter],
    initialPageParam: "",
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams({ limit: "50" });
      if (search) params.set("search", search);
      if (sort) params.set("sort", sort);
      if (pageParam) params.set("cursor", pageParam);
      if (filters.length) params.set("filters", JSON.stringify(filters));
      return apiFetch<DocRecord[]>(`/api/${encodeURIComponent(doctype)}?${params}`);
    },
    getNextPageParam: (last) => (last.meta["nextCursor"] as string | null) ?? undefined,
  });

  const rows: ListRow[] = (list.data?.pages.flatMap((p) => p.data) ?? []).map((d) => ({
    id: d.id, name: d.name, docstatus: d.docstatus, data: d.data,
  }));
  const canCreate = list.data?.pages[0]?.meta["permissions"] as { can_create?: boolean } | undefined;
  const title = doctype === "Task" ? "Công việc" : doctype;

  if (meta.isError) {
    const err = meta.error as ApiClientError;
    return (
      <>
        <PageHeader title={title} />
        <ErrorState message={err.message} onRetry={() => void meta.refetch()} />
      </>
    );
  }

  return (
    <>
      <PageHeader
        title={title}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => setShowDisplay((v) => !v)}>
              <SlidersHorizontal className="size-3.5" /> Hiển thị
            </Button>
            <div className="flex items-center rounded-md border border-border" role="group" aria-label="Kiểu xem">
              {([
                ["list", List, "Danh sách"],
                ["kanban", Columns3, "Kanban"],
                ["calendar", CalendarDays, "Lịch"],
              ] as const).map(([mode, Icon, label]) => (
                <button
                  key={mode}
                  type="button"
                  aria-label={label}
                  aria-pressed={view === mode}
                  onClick={() => void setView(mode)}
                  className={`flex h-7 w-8 items-center justify-center transition-colors duration-100 ${view === mode ? "bg-accent-soft text-accent" : "text-muted-foreground hover:bg-surface-subtle"}`}
                >
                  <Icon className="size-3.5" />
                </button>
              ))}
            </div>
            {canCreate?.can_create && (
              <Button size="sm" onClick={() => router.push(`/app/${slugForDoctype(doctype)}/new`)}>
                <Plus className="size-3.5" /> Tạo mới
              </Button>
            )}
          </>
        }
      />
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
        <div className="w-56">
          <Input
            aria-label="Tìm kiếm"
            placeholder="Tìm kiếm…  ( / )"
            value={search}
            onChange={(e) => void setSearch(e.target.value || null)}
          />
        </div>
        {(meta.data?.filters ?? []).filter((f) => f.fieldname === "status").map((f) => (
          <span key={f.fieldname} className="flex items-center gap-1">
            {(f.options ?? []).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => void setStatusFilter(statusFilter === option ? null : option)}
                className={`flex h-7 items-center gap-1 rounded-full border px-2.5 text-[12px] transition-colors duration-100 ${
                  statusFilter === option
                    ? "border-accent bg-accent-soft text-accent"
                    : "border-border text-muted-foreground hover:bg-surface-subtle"
                }`}
              >
                {f.label}: {option}
                {statusFilter === option && <X className="size-3" />}
              </button>
            ))}
          </span>
        ))}
        {showDisplay && (
          <div className="flex items-center gap-2" aria-label="Tùy chọn hiển thị">
            <div className="w-40">
              <Select
                ariaLabel="Nhóm theo"
                value={groupBy}
                onValueChange={(v) => void setGroupBy(v)}
                options={[
                  { value: "status", label: "Nhóm: Trạng thái" },
                  { value: "priority", label: "Nhóm: Ưu tiên" },
                  { value: "docstatus", label: "Nhóm: Vòng đời" },
                  { value: "none", label: "Không nhóm" },
                ]}
              />
            </div>
            <div className="w-40">
              <Select
                ariaLabel="Sắp xếp"
                value={sort || "name"}
                onValueChange={(v) => void setSort(v)}
                options={[
                  { value: "name", label: "Sắp xếp: Mã" },
                  { value: "title", label: "Sắp xếp: Tiêu đề" },
                  { value: "due_date", label: "Sắp xếp: Hạn" },
                ]}
              />
            </div>
            <Button variant="ghost" size="sm" onClick={() => void setCompact(compact ? null : "1")}>
              {compact ? "Mật độ thường" : "Mật độ gọn"}
            </Button>
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-1.5">
        <span className="text-[12px] text-muted-foreground">Khung xem đã lưu:</span>
        {savedViews.map((v) => (
          <button key={v.name} type="button" className="rounded-full border border-border px-2.5 py-0.5 text-[12px] hover:bg-surface-subtle"
            onClick={() => router.push(`${window.location.pathname}?${v.query}`)}>
            {v.name}
          </button>
        ))}
        <Button variant="ghost" size="sm" onClick={() => {
          const name = window.prompt("Tên khung xem");
          if (!name) return;
          const next = [...savedViews.filter((v) => v.name !== name), { name, query: window.location.search.slice(1) }];
          setSavedViews(next);
          localStorage.setItem(`hass:views:${doctype}`, JSON.stringify(next));
          toast.success("Đã lưu khung xem");
        }}>
          Lưu khung xem hiện tại
        </Button>
        {selected.size > 0 && (
          <span className="ml-auto flex items-center gap-2">
            <span>Đã chọn {selected.size}</span>
            <Button size="sm" variant="outline" onClick={async () => {
              let ok = 0;
              for (const docId of selected) {
                try {
                  await apiFetch(`/api/${encodeURIComponent(doctype)}/${docId}/submit`, { method: "POST", body: "{}" });
                  ok += 1;
                } catch { /* báo tổng ở toast */ }
              }
              toast.success(`Đã ghi sổ ${ok}/${selected.size} bản ghi`);
              setSelected(new Set());
              void list.refetch();
            }}>
              Ghi sổ hàng loạt
            </Button>
            <Button size="sm" variant="outline" onClick={() => {
              const chosen = rows.filter((r) => selected.has(r.id));
              const csv = ["name,title,status", ...chosen.map((r) => [r.name, String(r.data["title"] ?? ""), String(r.data["status"] ?? "")].join(","))].join("\n");
              const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
              const a = document.createElement("a");
              a.href = url; a.download = `${doctype}.csv`; a.click();
              URL.revokeObjectURL(url);
            }}>
              Xuất CSV
            </Button>
          </span>
        )}
      </div>
      {view === "kanban" ? (
        <div className="grid grid-cols-1 gap-3 px-4 py-3 md:grid-cols-3" aria-label="Kanban theo trạng thái">
          {["Mở", "Đang làm", "Hoàn thành"].map((status) => (
            <section key={status} className="rounded-lg bg-surface-subtle p-2">
              <h2 className="px-1 pb-2 text-[12px] font-medium">
                {status} <span className="text-muted-foreground">{rows.filter((r) => r.data["status"] === status).length}</span>
              </h2>
              <div className="space-y-2">
                {rows.filter((r) => r.data["status"] === status).map((row) => (
                  <button key={row.id} type="button" onClick={() => router.push(`/app/${slugForDoctype(doctype)}/${row.id}`)}
                    className="block w-full rounded-lg border border-border bg-background p-3 text-left transition-colors duration-100 hover:bg-accent-soft/50">
                    <span className="block font-medium">{String(row.data["title"] ?? row.name)}</span>
                    <span className="font-mono text-[11px] text-muted-foreground">{row.name}</span>
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      ) : view === "calendar" ? (
        <div className="space-y-1 px-4 py-3" aria-label="Lịch theo hạn">
          {[...rows].sort((a, b) => String(a.data["due_date"] ?? "9999").localeCompare(String(b.data["due_date"] ?? "9999"))).map((row) => (
            <button key={row.id} type="button" onClick={() => router.push(`/app/${slugForDoctype(doctype)}/${row.id}`)}
              className="flex h-9 w-full items-center gap-3 rounded-md px-3 text-left transition-colors duration-100 hover:bg-surface-subtle">
              <span className="w-28 font-mono text-[12px] text-muted-foreground">{String(row.data["due_date"] ?? "Chưa có hạn")}</span>
              <span className="font-medium">{String(row.data["title"] ?? row.name)}</span>
              <span className="ml-auto text-muted-foreground">{String(row.data["status"] ?? "")}</span>
            </button>
          ))}
          {rows.length === 0 && <p className="py-8 text-center text-muted-foreground">Chưa có bản ghi nào.</p>}
        </div>
      ) : (
      <DataList
        columns={meta.data?.columns ?? []}
        rows={rows}
        {...(groupBy && groupBy !== "none" ? { groupBy } : {})}
        compact={compact === "1"}
        loading={meta.isLoading || list.isLoading}
        {...(list.isError ? { error: (list.error as ApiClientError).message, onRetry: () => void list.refetch() } : {})}
        selected={selected}
        onSelectedChange={setSelected}
        onOpen={(row) => router.push(`/app/${slugForDoctype(doctype)}/${row.id}`)}
        onPeek={(row) => setPeek(row)}
        emptyAction={
          canCreate?.can_create ? (
            <Button size="sm" onClick={() => router.push(`/app/${slugForDoctype(doctype)}/new`)}>Tạo mới</Button>
          ) : undefined
        }
      />
      )}
      <PeekPanel
        open={!!peek}
        title={peek ? String(peek.data["title"] ?? peek.name) : ""}
        onClose={() => setPeek(null)}
        footer={
          peek ? (
            <Button size="sm" onClick={() => router.push(`/app/${slugForDoctype(doctype)}/${peek.id}`)}>
              Mở đầy đủ
            </Button>
          ) : undefined
        }
      >
        {peek && (
          <dl className="space-y-3">
            <div className="flex justify-between"><dt className="text-muted-foreground">Mã</dt><dd className="font-mono">{peek.name}</dd></div>
            <div className="flex justify-between"><dt className="text-muted-foreground">Vòng đời</dt>
              <dd><StatusDot status={peek.docstatus === 1 ? "submitted" : peek.docstatus === 2 ? "cancelled" : "draft"} /></dd></div>
            {(meta.data?.columns ?? []).map((c) => (
              <div key={c.fieldname} className="flex justify-between gap-4">
                <dt className="text-muted-foreground">{c.label}</dt>
                <dd className="text-right">{String(peek.data[c.fieldname] ?? "—")}</dd>
              </div>
            ))}
          </dl>
        )}
      </PeekPanel>
      {list.hasNextPage && (
        <div className="flex justify-center py-3">
          <Button variant="outline" size="sm" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            Tải thêm
          </Button>
        </div>
      )}
    </>
  );
}
