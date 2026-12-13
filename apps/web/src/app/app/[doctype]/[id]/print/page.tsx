"use client";
import { Button, DataSkeleton, ErrorState } from "@hass/ui";
import { useQuery } from "@tanstack/react-query";
import { use } from "react";
import { apiFetch, ApiClientError } from "../../../../../lib/api";
import { SLUG_TO_DOCTYPE, type DocRecord, type MetaResponse } from "../../../../../lib/types";

export default function PrintPage({ params }: { params: Promise<{ doctype: string; id: string }> }) {
  const { doctype: slug, id } = use(params);
  const doctype = SLUG_TO_DOCTYPE[slug] ?? slug;
  const meta = useQuery({
    queryKey: ["meta", doctype],
    queryFn: async () => (await apiFetch<MetaResponse>(`/api/meta/${encodeURIComponent(doctype)}`)).data,
  });
  const doc = useQuery({
    queryKey: ["doc", doctype, id],
    queryFn: async () => (await apiFetch<DocRecord>(`/api/${encodeURIComponent(doctype)}/${id}`)).data,
  });
  if (meta.isLoading || doc.isLoading) return <DataSkeleton />;
  if (meta.isError || doc.isError) {
    return <ErrorState message={((meta.error ?? doc.error) as ApiClientError).message} onRetry={() => void doc.refetch()} />;
  }
  if (!meta.data || !doc.data) return null;
  return (
    <main className="mx-auto max-w-[800px] bg-white p-8 text-black print:p-0">
      <div className="flex items-start justify-between pb-4 print:hidden">
        <p className="text-muted-foreground">Xem trước bản in</p>
        <Button size="sm" onClick={() => window.print()}>In / Lưu PDF</Button>
      </div>
      <h1 className="text-[20px] font-semibold">{String(doc.data.data[meta.data.def.titleField] ?? doc.data.name)}</h1>
      <p className="pb-6 font-mono text-[12px]">{doc.data.name} · {doctype}</p>
      <dl className="grid grid-cols-2 gap-x-8 gap-y-3">
        {meta.data.def.fields.filter((f) => f.fieldtype !== "Table" && !f.hidden).map((f) => (
          <div key={f.fieldname} className="flex justify-between border-b border-neutral-200 pb-1">
            <dt className="text-neutral-500">{f.label}</dt>
            <dd className="font-medium">{String(doc.data?.data[f.fieldname] ?? "—")}</dd>
          </div>
        ))}
      </dl>
      {Object.entries(doc.data.children ?? {}).map(([field, rows]) => (
        <section key={field} className="pt-6">
          <h2 className="pb-2 font-semibold">{field}</h2>
          <ul className="space-y-1">
            {rows.map((row) => (
              <li key={row.id} className="flex justify-between border-b border-neutral-100 pb-1">
                <span>{String(row.data["description"] ?? "")}</span>
                <span className="font-mono">{String(row.data["amount"] ?? "")}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </main>
  );
}
