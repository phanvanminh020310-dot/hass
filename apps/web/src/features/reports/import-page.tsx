"use client";
import { Button, DataSkeleton, EmptyState, ErrorState, Input, PageHeader, ReportTable, Select } from "@hass/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Upload } from "lucide-react";
import { useState } from "react";
import { apiFetch, ApiClientError } from "../../lib/api";

interface ImportResult {
  total: number; valid: number; created: number; names: string[];
  errors: { row: number; fields: Record<string, string> }[];
}

/** M9-T04: import CSV/XLSX — kiểm tra khô trước, lỗi từng dòng, rồi import thật. */
export function ImportPage() {
  const [doctype, setDoctype] = useState("Sales Invoice");
  const [fileName, setFileName] = useState("");
  const [payload, setPayload] = useState<{ format: "csv" | "xlsx"; content: string } | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState("");

  const meta = useQuery({
    queryKey: ["meta-list"],
    queryFn: async () => (await apiFetch<{ name: string; module: string }[]>("/api/meta")).data,
  });
  const runImport = useMutation({
    mutationFn: async (dryRun: boolean) => {
      if (!payload) throw new Error("Chưa chọn file");
      return (await apiFetch<ImportResult>(`/api/import/${encodeURIComponent(doctype)}`, {
        method: "POST", body: JSON.stringify({ ...payload, dryRun }),
      })).data;
    },
    onSuccess: (data) => { setResult(data); setError(""); },
    onError: (e) => setError((e as ApiClientError).message),
  });

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setFileName(file.name); setResult(null);
    if (file.name.toLowerCase().endsWith(".xlsx")) {
      const buffer = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      for (let i = 0; i < buffer.length; i += 0x8000) {
        binary += String.fromCharCode(...buffer.subarray(i, i + 0x8000));
      }
      setPayload({ format: "xlsx", content: btoa(binary) });
    } else {
      setPayload({ format: "csv", content: await file.text() });
    }
  };

  return (
    <>
      <PageHeader title="Nhập dữ liệu" description="CSV/XLSX với cột là tên trường; kiểm tra khô báo lỗi từng dòng trước khi ghi" />
      <div className="space-y-3 px-4 py-4">
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-56">
            <Select ariaLabel="Loại chứng từ" value={doctype} onValueChange={setDoctype}
              options={(meta.data ?? []).map((d) => ({ value: d.name, label: d.name }))} />
          </div>
          <Input aria-label="File CSV hoặc XLSX" type="file" accept=".csv,.xlsx" className="w-72"
            onChange={(e) => void onFile(e.target.files?.[0])} />
          <Button size="sm" variant="outline" disabled={!payload || runImport.isPending}
            onClick={() => runImport.mutate(true)}>Kiểm tra khô</Button>
          <Button size="sm" disabled={!payload || runImport.isPending}
            onClick={() => runImport.mutate(false)}>Import thật</Button>
        </div>
        {fileName && <p className="text-[13px] text-muted-foreground">File: {fileName}</p>}
        {error ? <ErrorState message={error} onRetry={() => runImport.mutate(true)} />
          : runImport.isPending ? <DataSkeleton />
          : !result ? <EmptyState icon={Upload}
              title="Chọn loại chứng từ và file CSV/XLSX, kiểm tra khô trước khi import." />
          : (
            <>
              <p className="text-[13px]" role="status">
                Tổng {result.total} dòng · hợp lệ {result.valid} · đã tạo {result.created}
                {result.errors.length > 0 ? ` · lỗi ${result.errors.length} dòng` : ""}
              </p>
              {result.errors.length > 0 && (
                <ReportTable label="Lỗi import theo dòng">
                  <thead><tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                    <th className="px-2 py-1.5">Dòng</th><th className="px-2 py-1.5">Lỗi</th></tr></thead>
                  <tbody>
                    {result.errors.slice(0, 200).map((e) => (
                      <tr key={e.row} className="border-b border-border/60">
                        <td className="px-2 py-1.5 font-mono text-[12px]">{e.row}</td>
                        <td className="px-2 py-1.5">{Object.entries(e.fields)
                          .map(([field, message]) => `${field}: ${message}`).join("; ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </ReportTable>
              )}
            </>
          )}
      </div>
    </>
  );
}
