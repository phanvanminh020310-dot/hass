"use client";
import { Button, DataSkeleton, DocForm, ErrorState, PageHeader, StatusDot } from "@hass/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { apiFetch, ApiClientError } from "../../lib/api";
import { slugForDoctype, type DocRecord, type MetaResponse } from "../../lib/types";
import { ActionBar } from "./action-bar";
import { ChildGridSection } from "./child-grid-section";
import { LinkField } from "./link-field";
import { TimelinePanel } from "./timeline-panel";
import { InvoiceTotalsPanel } from "./invoice-totals";
import { TradingPanel } from "./trading-panel";
import { AssetPanel } from "./asset-panel";

export function DocPage({ doctype, id }: { doctype: string; id: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const isNew = id === "new";
  const slug = slugForDoctype(doctype);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [children, setChildren] = useState<Record<string, Record<string, unknown>[]>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [savedAt, setSavedAt] = useState<string>("");
  const dirtyRef = useRef(false);

  const meta = useQuery({
    queryKey: ["meta", doctype],
    queryFn: async () => (await apiFetch<MetaResponse>(`/api/meta/${encodeURIComponent(doctype)}`)).data,
  });
  const doc = useQuery({
    queryKey: ["doc", doctype, id],
    enabled: !isNew,
    queryFn: async () =>
      (await apiFetch<DocRecord>(`/api/${encodeURIComponent(doctype)}/${id}`)).data,
  });

  useEffect(() => {
    if (doc.data && !dirtyRef.current) {
      setValues(doc.data.data);
      const next: Record<string, Record<string, unknown>[]> = {};
      for (const [field, rows] of Object.entries(doc.data.children ?? {})) {
        next[field] = rows.map((r) => ({ id: r.id, ...r.data }));
      }
      setChildren(next);
    }
  }, [doc.data]);

  useEffect(() => {
    if (isNew && meta.data && !dirtyRef.current) {
      const defaults: Record<string, unknown> = {};
      for (const field of meta.data.def.fields) {
        if (field.default !== undefined) defaults[field.fieldname] = field.default;
      }
      setValues(defaults);
    }
  }, [isNew, meta.data]);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["doc", doctype, id] });
    void queryClient.invalidateQueries({ queryKey: ["list", doctype] });
  };

  const save = useMutation({
    mutationFn: async () => {
      if (isNew) {
        return apiFetch<DocRecord>(`/api/${encodeURIComponent(doctype)}`, {
          method: "POST",
          body: JSON.stringify({ data: values, children }),
        });
      }
      return apiFetch<DocRecord>(`/api/${encodeURIComponent(doctype)}/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ data: values, version: doc.data?.version ?? 1, children }),
      });
    },
    onSuccess: (res) => {
      dirtyRef.current = false;
      setErrors({});
      setSavedAt("Đã lưu");
      toast.success("Đã lưu chứng từ");
      invalidate();
      if (isNew) router.replace(`/app/${slug}/${res.data.id}`);
    },
    onError: (error) => {
      if (error instanceof ApiClientError) {
        setErrors(error.fields);
        toast.error(error.message);
      }
    },
  });

  // Autosave nháp debounce 1.5s, chỉ docstatus 0 (§5).
  useEffect(() => {
    if (isNew || !dirtyRef.current || doc.data?.docstatus !== 0) return;
    const timer = setTimeout(() => save.mutate(), 1500);
    return () => clearTimeout(timer);
  }, [values, children]);

  const action = useMutation({
    mutationFn: async (name: "submit" | "cancel" | "amend") =>
      apiFetch<DocRecord>(`/api/${encodeURIComponent(doctype)}/${id}/${name}`, { method: "POST", body: "{}" }),
    onSuccess: (res, name) => {
      toast.success(name === "submit" ? "Đã ghi sổ" : name === "cancel" ? "Đã hủy chứng từ" : "Đã tạo bản sửa đổi");
      invalidate();
      if (name === "amend") router.push(`/app/${slug}/${res.data.id}`);
    },
    onError: (error) => toast.error(error instanceof ApiClientError ? error.message : "Thao tác thất bại"),
  });

  if (meta.isLoading || (!isNew && doc.isLoading)) {
    return (<><PageHeader title={doctype} /><DataSkeleton /></>);
  }
  if (meta.isError || doc.isError) {
    const err = (meta.error ?? doc.error) as ApiClientError;
    return (<><PageHeader title={doctype} /><ErrorState message={err.message} onRetry={() => { void meta.refetch(); void doc.refetch(); }} /></>);
  }
  if (!meta.data) return null;

  const docstatus = isNew ? 0 : (doc.data?.docstatus ?? 0);
  const permissions = doc.data?.permissions ?? {};
  const title = isNew ? `Tạo ${doctype}` : String(values[meta.data.def.titleField] ?? doc.data?.name ?? doctype);

  return (
    <>
      <PageHeader
        title={title}
        {...(isNew ? { description: "Bản nháp mới" } : doc.data?.name ? { description: doc.data.name } : {})}
        actions={
          <>
            {savedAt && <span className="text-muted-foreground">{savedAt}</span>}
            <StatusDot status={docstatus === 1 ? "submitted" : docstatus === 2 ? "cancelled" : "draft"} />
            <ActionBar
              docstatus={docstatus}
              permissions={permissions}
              isNew={isNew}
              saving={save.isPending}
              onSave={() => save.mutate()}
              onAction={(name) => action.mutate(name)}
            />
          </>
        }
      />
      <div className="flex items-center gap-2 border-b border-border px-4 py-2" aria-label="Vòng đời chứng từ">
        {["Nháp", "Đã ghi sổ", "Đã hủy"].map((step, i) => (
          <span key={step} className="flex items-center gap-2">
            <span className={`flex size-5 items-center justify-center rounded-full text-[11px] ${docstatus === i ? "bg-accent text-white" : "bg-surface-subtle text-muted-foreground"}`}>
              {i + 1}
            </span>
            <span className={docstatus === i ? "font-medium" : "text-muted-foreground"}>{step}</span>
            {i < 2 && <span className="h-px w-8 bg-border-strong" />}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-6 px-4 py-4 xl:grid-cols-[minmax(0,1fr)_300px]">
        <div>
          <DocForm
            fields={meta.data.def.fields}
            values={values}
            docstatus={docstatus}
            errors={errors}
            onChange={(fieldname, value) => {
              dirtyRef.current = true;
              setSavedAt("");
              setValues((prev) => ({ ...prev, [fieldname]: value }));
            }}
            renderLink={(field, value, onChange, disabled) => (
              <LinkField
                doctype={field.options ?? ""}
                value={value}
                disabled={disabled}
                label={field.label}
                onChange={onChange}
              />
            )}
            renderTable={(field) => (
              <ChildGridSection
                childDef={meta.data?.childDefs.find((d) => d.name === field.options)}
                rows={children[field.fieldname] ?? []}
                {...(doc.data?.childrenTotals?.[field.fieldname]
                  ? { totals: doc.data.childrenTotals[field.fieldname] }
                  : {})}
                disabled={docstatus !== 0}
                onChange={(rows) => {
                  dirtyRef.current = true;
                  setChildren((prev) => ({ ...prev, [field.fieldname]: rows }));
                }}
              />
            )}
          />
          {!isNew && (
            <div className="pt-4">
              <Button variant="ghost" size="sm" onClick={() => router.push(`/app/${slug}`)}>
                ← Về danh sách
              </Button>
            </div>
          )}
        </div>
        <aside className="space-y-4">
          <section aria-label="Thuộc tính" className="rounded-lg border border-border p-3">
            <h2 className="pb-2 text-[13px] font-semibold">Thuộc tính</h2>
            <dl className="space-y-2 text-[13px]">
              <div className="flex justify-between"><dt className="text-muted-foreground">Mã</dt><dd className="font-mono">{doc.data?.name ?? "—"}</dd></div>
              <div className="flex justify-between"><dt className="text-muted-foreground">Phiên bản</dt><dd>{doc.data?.version ?? "—"}</dd></div>
              {doc.data?.amendedFrom && (
                <div className="flex justify-between"><dt className="text-muted-foreground">Sửa đổi từ</dt><dd className="font-mono">{doc.data.amendedFrom}</dd></div>
              )}
            </dl>
          </section>
          {(doctype === "Sales Invoice" || doctype === "Purchase Invoice") && (
            <InvoiceTotalsPanel values={values} children={children} />
          )}
          {!isNew && ["Quotation", "Sales Order", "Request for Quotation",
            "Supplier Quotation", "Purchase Order", "Delivery Note",
            "Purchase Receipt", "Material Request", "Sales Invoice",
            "Purchase Invoice"].includes(doctype) && (
            <TradingPanel doctype={doctype} id={id} docstatus={docstatus}
              values={values} />
          )}
          {!isNew && doctype === "Asset" && doc.data && (
            <AssetPanel name={doc.data.name} docstatus={docstatus} />
          )}
          {!isNew && <TimelinePanel doctype={doctype} id={id} canWrite={permissions["can_write"] ?? false} />}
        </aside>
      </div>
    </>
  );
}
