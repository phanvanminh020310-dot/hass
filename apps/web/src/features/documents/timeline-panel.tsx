"use client";
import { Button, DataSkeleton, ErrorState, Input } from "@hass/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { apiDownloadBlob, apiFetch, ApiClientError } from "../../lib/api";

interface Timeline {
  comments: { id: string; authorId: string; body: string }[];
  audit: { id: string; action: string; actorId: string; diff: Record<string, { from: unknown; to: unknown }>; createdAt: string }[];
  summary: { comments: number; assignees: string[]; tags: string[]; attachments: number };
  attachments: { id: string; file_name: string; size_bytes: number }[];
}

export function TimelinePanel({ doctype, id, canWrite }: { doctype: string; id: string; canWrite: boolean }) {
  const queryClient = useQueryClient();
  const [comment, setComment] = useState("");
  const timeline = useQuery({
    queryKey: ["timeline", doctype, id],
    queryFn: async () =>
      (await apiFetch<Timeline>(`/api/${encodeURIComponent(doctype)}/${id}/timeline`)).data,
  });
  const addComment = useMutation({
    mutationFn: async () =>
      apiFetch(`/api/${encodeURIComponent(doctype)}/${id}/comments`, {
        method: "POST", body: JSON.stringify({ body: comment }),
      }),
    onSuccess: () => {
      setComment("");
      void queryClient.invalidateQueries({ queryKey: ["timeline", doctype, id] });
    },
    onError: (e) => toast.error(e instanceof ApiClientError ? e.message : "Không gửi được bình luận"),
  });
  const addAttachment = useMutation({
    mutationFn: async (file: File) => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 8192) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      }
      return apiFetch(`/api/${encodeURIComponent(doctype)}/${id}/attachments`, {
        method: "POST",
        body: JSON.stringify({ fileName: file.name,
          contentType: file.type || "text/plain", contentBase64: btoa(binary) }),
      });
    },
    onSuccess: () => {
      toast.success("Đã đính kèm tệp");
      void queryClient.invalidateQueries({ queryKey: ["timeline", doctype, id] });
    },
    onError: (e) => toast.error(e instanceof ApiClientError ? e.message : "Không đính kèm được"),
  });

  async function downloadAttachment(attachmentId: string, fileName: string) {
    try {
      const blob = await apiDownloadBlob(
        `/api/${encodeURIComponent(doctype)}/${id}/attachments/${attachmentId}/download`);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url; link.download = fileName; link.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast.error(e instanceof ApiClientError ? e.message : "Không tải được tệp");
    }
  }

  return (
    <section aria-label="Dòng thời gian" className="rounded-lg border border-border p-3">
      <h2 className="pb-2 text-[13px] font-semibold">Dòng thời gian</h2>
      {timeline.isLoading && <DataSkeleton rows={3} />}
      {timeline.isError && (
        <ErrorState message={(timeline.error as ApiClientError).message} onRetry={() => void timeline.refetch()} />
      )}
      {timeline.data && (
        <div className="space-y-3">
          <ul className="space-y-2">
            {timeline.data.audit.map((entry) => (
              <li key={entry.id} className="border-l-2 border-border pl-3">
                <p className="font-medium">{{ create: "Tạo mới", save: "Lưu", submit: "Ghi sổ", cancel: "Hủy", amend: "Sửa đổi", delete: "Xóa" }[entry.action] ?? entry.action}</p>
                <p className="text-[12px] text-muted-foreground">
                  {new Date(entry.createdAt).toLocaleString("vi-VN")} · {Object.keys(entry.diff).join(", ") || "—"}
                </p>
              </li>
            ))}
            {timeline.data.comments.map((c) => (
              <li key={c.id} className="rounded-md bg-surface-subtle px-3 py-2">
                <p>{c.body}</p>
              </li>
            ))}
            {timeline.data.attachments.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-2">
                <span className="truncate">{a.file_name}</span>
                <span className="flex items-center gap-2">
                  <span className="font-mono text-[12px] text-muted-foreground">{a.size_bytes} B</span>
                  <Button type="button" size="sm" variant="ghost"
                    onClick={() => void downloadAttachment(a.id, a.file_name)}>
                    Tải xuống
                  </Button>
                </span>
              </li>
            ))}
          </ul>
          <form
            className="flex gap-2"
            onSubmit={(e) => { e.preventDefault(); if (comment.trim()) addComment.mutate(); }}
          >
            <Input aria-label="Bình luận" placeholder="Viết bình luận…" value={comment} onChange={(e) => setComment(e.target.value)} />
            <Button type="submit" size="sm" disabled={addComment.isPending}>Gửi</Button>
          </form>
          {canWrite && (
            <label className="block">
              <span className="sr-only">Đính kèm tệp</span>
              <input
                type="file"
                aria-label="Đính kèm tệp"
                className="text-[12px] text-muted-foreground file:mr-2 file:rounded-md file:border file:border-border file:bg-background file:px-2 file:py-1 file:text-[12px]"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) addAttachment.mutate(f); }}
              />
            </label>
          )}
        </div>
      )}
    </section>
  );
}
