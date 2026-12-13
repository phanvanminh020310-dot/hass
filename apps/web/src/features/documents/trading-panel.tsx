"use client";
import { Button, ErrorState } from "@hass/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { apiFetch, ApiClientError } from "../../lib/api";
import { slugForDoctype, type DocRecord } from "../../lib/types";

interface LinkRef {
  doctype: string; id: string; name: string; docstatus: number;
  status: string | null;
}
interface LinksResponse {
  document: { doctype: string; id: string; name: string };
  sources: LinkRef[]; targets: LinkRef[]; mapTargets: string[];
}

const TARGET_LABEL: Record<string, string> = {
  "Sales Order": "Đơn bán hàng",
  "Delivery Note": "Phiếu xuất giao",
  "Sales Invoice": "Hóa đơn bán",
  "Purchase Order": "Đơn mua hàng",
  "Purchase Receipt": "Phiếu nhập mua",
  "Purchase Invoice": "Hóa đơn mua",
  "Supplier Quotation": "Báo giá NCC",
  "Request for Quotation": "Yêu cầu báo giá",
  "Stock Entry": "Phiếu kho",
};
const PROGRESS: [string, string][] = [
  ["per_ordered", "Đã đặt hàng"],
  ["per_delivered", "Đã giao hàng"],
  ["per_received", "Đã nhận hàng"],
  ["per_billed", "Đã xuất hóa đơn"],
];

/**
 * Panel mua/bán (M7-T07): thanh tiến độ giao/bill, nút Tạo từ… theo
 * map targets server trả, sơ đồ liên kết nguồn/đích, duyệt PO.
 */
export function TradingPanel({ doctype, id, docstatus, values }: {
  doctype: string; id: string; docstatus: number;
  values: Record<string, unknown>;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const links = useQuery({
    queryKey: ["doc-links", id],
    queryFn: async () =>
      (await apiFetch<LinksResponse>(`/api/documents/${id}/links`)).data,
  });
  const createFrom = useMutation({
    mutationFn: async (targetDoctype: string) =>
      apiFetch<DocRecord>("/api/map", {
        method: "POST",
        body: JSON.stringify({ sourceId: id, targetDoctype }),
      }),
    onSuccess: (res, targetDoctype) => {
      toast.success(`Đã tạo ${TARGET_LABEL[targetDoctype] ?? targetDoctype} ${res.data.name}`);
      void queryClient.invalidateQueries({ queryKey: ["doc-links", id] });
      router.push(`/app/${slugForDoctype(targetDoctype)}/${res.data.id}`);
    },
    onError: (error) => toast.error(
      error instanceof ApiClientError ? error.message : "Tạo chứng từ thất bại"),
  });
  const approval = useMutation({
    mutationFn: async (path: string) =>
      apiFetch<DocRecord>(`/api/purchase-orders/${id}/${path}`, {
        method: "POST", body: "{}",
      }),
    onSuccess: () => {
      toast.success("Đã cập nhật phê duyệt đơn mua");
      void queryClient.invalidateQueries({ queryKey: ["doc", doctype, id] });
    },
    onError: (error) => toast.error(
      error instanceof ApiClientError ? error.message : "Phê duyệt thất bại"),
  });

  const progress = PROGRESS.filter(([field]) =>
    typeof values[field] === "string");
  const approvalStatus = typeof values["approval_status"] === "string"
    ? values["approval_status"] : null;

  return (
    <section aria-label="Chuỗi mua bán" className="rounded-lg border border-border p-3">
      <h2 className="pb-2 text-[13px] font-semibold">Chuỗi mua / bán</h2>
      {typeof values["status"] === "string" && (
        <p className="pb-2 text-[13px]">
          Trạng thái: <span className="font-medium">{values["status"]}</span>
        </p>
      )}
      {progress.map(([field, label]) => {
        const percent = Math.min(100, Number(values[field]) || 0);
        return (
          <div key={field} className="pb-2">
            <div className="flex justify-between text-[12px]">
              <span className="text-muted-foreground">{label}</span>
              <span className="font-mono">{String(values[field])}%</span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-subtle"
              role="progressbar" aria-valuenow={percent} aria-label={label}>
              <div className="h-full bg-accent transition-all duration-200"
                style={{ width: `${percent}%` }} />
            </div>
          </div>
        );
      })}
      {typeof values["credit_warning"] === "string" && (
        <p className="pb-2 text-[12px] text-warning">{values["credit_warning"]}</p>
      )}
      {typeof values["stock_warning"] === "string" && (
        <p className="pb-2 text-[12px] text-warning">{values["stock_warning"]}</p>
      )}

      {doctype === "Purchase Order" && docstatus === 0 && (
        <div className="space-y-2 pb-2">
          <p className="text-[13px]">
            Phê duyệt: <span className="font-medium">
              {approvalStatus ?? "Chưa gửi duyệt"}</span>
          </p>
          <div className="flex flex-wrap gap-2">
            {approvalStatus !== "Chờ duyệt" && approvalStatus !== "Đã duyệt" && (
              <Button size="sm" variant="outline" disabled={approval.isPending}
                onClick={() => approval.mutate("request-approval")}>
                Gửi duyệt
              </Button>
            )}
            {approvalStatus === "Chờ duyệt" && (
              <>
                <Button size="sm" disabled={approval.isPending}
                  onClick={() => approval.mutate("approve")}>Duyệt</Button>
                <Button size="sm" variant="destructive" disabled={approval.isPending}
                  onClick={() => approval.mutate("reject")}>Từ chối</Button>
              </>
            )}
          </div>
        </div>
      )}

      {links.isError ? (
        <ErrorState message="Không tải được liên kết chứng từ"
          onRetry={() => void links.refetch()} />
      ) : links.data ? (
        <>
          {docstatus === 1 && links.data.mapTargets.length > 0 && (
            <div className="space-y-2 pb-2">
              <p className="text-[12px] font-medium text-muted-foreground">
                Tạo từ chứng từ này
              </p>
              <div className="flex flex-wrap gap-2">
                {links.data.mapTargets.map((target) => (
                  <Button key={target} size="sm" variant="outline"
                    disabled={createFrom.isPending}
                    onClick={() => createFrom.mutate(target)}>
                    Tạo {TARGET_LABEL[target] ?? target}
                  </Button>
                ))}
              </div>
            </div>
          )}
          {(links.data.sources.length > 0 || links.data.targets.length > 0) && (
            <div className="space-y-1 text-[13px]">
              <p className="text-[12px] font-medium text-muted-foreground">
                Liên kết chứng từ
              </p>
              {links.data.sources.map((ref) => (
                <button key={`s-${ref.id}`} type="button"
                  className="block w-full rounded px-1 py-0.5 text-left hover:bg-surface-subtle"
                  onClick={() => router.push(`/app/${slugForDoctype(ref.doctype)}/${ref.id}`)}>
                  ← {ref.doctype} <span className="font-mono">{ref.name}</span>
                  {ref.status ? ` · ${ref.status}` : ""}
                </button>
              ))}
              {links.data.targets.map((ref) => (
                <button key={`t-${ref.id}`} type="button"
                  className="block w-full rounded px-1 py-0.5 text-left hover:bg-surface-subtle"
                  onClick={() => router.push(`/app/${slugForDoctype(ref.doctype)}/${ref.id}`)}>
                  → {ref.doctype} <span className="font-mono">{ref.name}</span>
                  {ref.status ? ` · ${ref.status}` : ""}
                </button>
              ))}
            </div>
          )}
          {docstatus === 1 && links.data.mapTargets.length === 0
            && links.data.sources.length === 0 && links.data.targets.length === 0 && (
            <p className="text-[13px] text-muted-foreground">
              Chưa có chứng từ liên kết.
            </p>
          )}
        </>
      ) : (
        <p className="text-[13px] text-muted-foreground">Đang tải liên kết…</p>
      )}
    </section>
  );
}
