"use client";
import { Button, DataList, ErrorState, Input, PageHeader, PeekPanel, Select, StatusDot, type ListRow } from "@hass/ui";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Plus, SlidersHorizontal, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { parseAsString, useQueryState } from "nuqs";
import { useMemo, useState } from "react";
import { apiFetch, ApiClientError } from "../../lib/api";
import type { DocRecord, MetaResponse } from "../../lib/types";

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
            {canCreate?.can_create && (
              <Button size="sm" onClick={() => router.push(`/app/${doctype.toLowerCase()}/new`)}>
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
      <DataList
        columns={meta.data?.columns ?? []}
        rows={rows}
        {...(groupBy && groupBy !== "none" ? { groupBy } : {})}
        compact={compact === "1"}
        loading={meta.isLoading || list.isLoading}
        {...(list.isError ? { error: (list.error as ApiClientError).message, onRetry: () => void list.refetch() } : {})}
        selected={selected}
        onSelectedChange={setSelected}
        onOpen={(row) => router.push(`/app/${doctype.toLowerCase()}/${row.id}`)}
        onPeek={(row) => setPeek(row)}
        emptyAction={
          canCreate?.can_create ? (
            <Button size="sm" onClick={() => router.push(`/app/${doctype.toLowerCase()}/new`)}>Tạo mới</Button>
          ) : undefined
        }
      />
      <PeekPanel
        open={!!peek}
        title={peek ? String(peek.data["title"] ?? peek.name) : ""}
        onClose={() => setPeek(null)}
        footer={
          peek ? (
            <Button size="sm" onClick={() => router.push(`/app/${doctype.toLowerCase()}/${peek.id}`)}>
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
