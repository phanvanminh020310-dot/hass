"use client";
import {
  Button, DataSkeleton, EmptyState, ErrorState, Input, Label, PageHeader,
} from "@hass/ui";
import { useMutation } from "@tanstack/react-query";
import { FileSearch, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiFetch, ApiClientError } from "../../lib/api";
import { slugForDoctype } from "../../lib/types";

interface ParsedQuery {
  doctype: string | null;
  doctypeLabel: string | null;
  filters: { field: string; op: string; value: string }[];
  explanation: string;
  understood: string[];
  suggestions: string[];
}
interface FilterResult {
  parsed: ParsedQuery;
  results: { id: string; name: string; title: string; docstatus: number }[];
}
interface Summary {
  name: string; title: string; docstatusLabel: string; lines: string[];
}

const DOCSTATUS_LABEL: Record<number, string> = {
  0: "Nháp", 1: "Đã ghi sổ", 2: "Đã hủy",
};

/**
 * Panel "Hỏi AI" (M10-X3): hỏi bằng tiếng Việt → filter deterministic ở
 * server + kết quả thật có quyền; bấm bản ghi để tóm tắt. Chỉ đọc.
 */
export function AiPanelPage() {
  const router = useRouter();
  const [text, setText] = useState("");
  const [summary, setSummary] = useState<Summary | null>(null);

  const ask = useMutation({
    mutationFn: async (question: string) =>
      (await apiFetch<FilterResult>("/api/ai/filter", {
        method: "POST", body: JSON.stringify({ text: question }),
      })).data,
    onSuccess: () => setSummary(null),
  });
  const summarize = useMutation({
    mutationFn: async (input: { doctype: string; id: string }) =>
      (await apiFetch<Summary>(
        `/api/ai/summarize/${encodeURIComponent(input.doctype)}/${input.id}`)).data,
    onSuccess: (data) => setSummary(data),
  });

  const data = ask.data;
  const errorMessage = ask.isError
    ? ask.error instanceof ApiClientError ? ask.error.message : "Không gọi được AI Copilot"
    : summarize.isError
      ? summarize.error instanceof ApiClientError
        ? summarize.error.message : "Không tóm tắt được chứng từ"
      : null;

  return (
    <div className="mx-auto w-full max-w-3xl">
      <PageHeader
        title="Hỏi AI"
        description="Chỉ đọc: lọc và tóm tắt từ dữ liệu thật, không tự sửa chứng từ"
      />
      <div className="space-y-4 px-4 py-4">
        <form
          className="space-y-2"
          onSubmit={(e) => { e.preventDefault(); if (text.trim()) ask.mutate(text.trim()); }}
        >
          <Label htmlFor="ai-question">Câu hỏi tiếng Việt</Label>
          <div className="flex gap-2">
            <Input
              id="ai-question" value={text} autoFocus
              placeholder="Ví dụ: hóa đơn bán chưa thanh toán tháng này"
              onChange={(e) => setText(e.target.value)}
            />
            <Button type="submit" disabled={ask.isPending || !text.trim()}>
              <Sparkles className="size-4" /> Hỏi
            </Button>
          </div>
        </form>

        {ask.isPending ? <DataSkeleton rows={4} /> : null}
        {errorMessage ? (
          <ErrorState message={errorMessage} onRetry={() => ask.mutate(text.trim())} />
        ) : null}

        {!ask.isPending && !data && !errorMessage ? (
          <EmptyState
            icon={Sparkles}
            title="Hỏi về chứng từ của bạn, ví dụ: công việc quá hạn ưu tiên cao; đơn bán trên 10 triệu."
          />
        ) : null}

        {data ? (
          <section className="space-y-3">
            <p className="text-[13px]">{data.parsed.explanation}</p>
            {data.parsed.filters.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {data.parsed.filters.map((f, i) => (
                  <span
                    key={`${f.field}-${i}`}
                    className="rounded-full border border-border bg-surface-subtle px-2 py-0.5 font-mono text-[11px]"
                  >
                    {f.field} {f.op} {f.value}
                  </span>
                ))}
              </div>
            ) : null}
            {data.parsed.doctype && data.results.length === 0 ? (
              <EmptyState icon={FileSearch} title="Không có bản ghi nào khớp điều kiện trên." />
            ) : null}
            {data.results.length > 0 ? (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {data.results.map((row) => (
                  <li key={row.id} className="flex items-center gap-2 px-4 py-2.5">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium">{row.title}</span>
                      <span className="block text-[12px] text-muted-foreground">
                        {row.name} · {DOCSTATUS_LABEL[row.docstatus] ?? row.docstatus}
                      </span>
                    </span>
                    <Button
                      variant="outline" size="sm" disabled={summarize.isPending}
                      onClick={() => data.parsed.doctype
                        && summarize.mutate({ doctype: data.parsed.doctype, id: row.id })}
                    >
                      Tóm tắt
                    </Button>
                    <Button
                      variant="ghost" size="sm"
                      onClick={() => data.parsed.doctype
                        && router.push(`/app/${slugForDoctype(data.parsed.doctype)}/${row.id}`)}
                    >
                      Mở
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
            {!data.parsed.doctype ? (
              <div className="flex flex-wrap gap-1.5">
                {data.parsed.suggestions.map((suggestion) => (
                  <Button
                    key={suggestion} variant="outline" size="sm"
                    onClick={() => { setText(suggestion); ask.mutate(suggestion); }}
                  >
                    {suggestion}
                  </Button>
                ))}
              </div>
            ) : null}
          </section>
        ) : null}

        {summarize.isPending ? <DataSkeleton rows={3} /> : null}
        {summary ? (
          <section className="rounded-lg border border-border bg-surface-subtle px-4 py-3">
            <h2 className="pb-2 text-[14px] font-semibold">
              Tóm tắt {summary.name} · {summary.docstatusLabel}
            </h2>
            <ul className="space-y-1 text-[13px]">
              {summary.lines.map((line, i) => <li key={i}>{line}</li>)}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  );
}
