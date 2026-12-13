"use client";
import { Button, DataSkeleton, ErrorState } from "@hass/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiFetch } from "../../lib/api";

interface ScheduleRow {
  index: number; scheduleDate: string; amount: string;
  accumulatedAfter: string; netBookValueAfter: string; status: string;
}
interface AssetDetail {
  asset: {
    name: string; status: string; cost: string;
    accumulatedDepreciation: string; netBookValue: string;
    location: string | null; custodian: string | null;
  };
  schedule: ScheduleRow[];
  events: { event_type: string; event_date: string; amount: string | null }[];
}

const fmt = (v: string) => Number(v).toLocaleString("vi-VN");

/** Panel tài sản (M8-T07): NBV, lịch khấu hao, sự kiện, chạy khấu hao đến hạn.
 * Mọi số do server tính (P1). */
export function AssetPanel({ name, docstatus }: {
  name: string; docstatus: number;
}) {
  const queryClient = useQueryClient();
  const detail = useQuery({
    queryKey: ["asset-detail", name],
    queryFn: async () =>
      (await apiFetch<AssetDetail>(
        `/api/assets/${encodeURIComponent(name)}/detail`)).data,
    enabled: docstatus === 1,
  });
  const runDepreciation = useMutation({
    mutationFn: async () => apiFetch<{ posted: unknown[] }>(
      "/api/assets/depreciation/run", {
        method: "POST",
        body: JSON.stringify({
          upToDate: new Date().toISOString().slice(0, 10),
          assetName: name,
        }),
      }),
    onSuccess: (res) => {
      toast.success(`Đã ghi khấu hao ${res.data.posted.length} kỳ`);
      void queryClient.invalidateQueries({ queryKey: ["asset-detail", name] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Lỗi khấu hao"),
  });
  if (docstatus !== 1) return null;
  if (detail.isLoading) return <DataSkeleton rows={4} />;
  if (detail.isError || !detail.data) {
    return <ErrorState message="Không tải được lịch khấu hao"
      onRetry={() => void detail.refetch()} />;
  }
  const { asset, schedule, events } = detail.data;
  const pending = schedule.filter((r) => r.status === "pending");
  return (
    <section aria-label="Khấu hao tài sản"
      className="rounded-lg border border-border p-3">
      <h2 className="pb-2 text-[13px] font-semibold">Khấu hao &amp; giá trị còn lại</h2>
      <dl className="space-y-1 text-[13px]">
        <div className="flex justify-between"><dt className="text-muted-foreground">Nguyên giá</dt><dd className="font-mono">{fmt(asset.cost)}</dd></div>
        <div className="flex justify-between"><dt className="text-muted-foreground">Hao mòn lũy kế</dt><dd className="font-mono">{fmt(asset.accumulatedDepreciation)}</dd></div>
        <div className="flex justify-between"><dt className="text-muted-foreground">Giá trị còn lại</dt><dd className="font-mono font-semibold">{fmt(asset.netBookValue)}</dd></div>
        <div className="flex justify-between"><dt className="text-muted-foreground">Kỳ còn lại</dt><dd className="font-mono">{pending.length}</dd></div>
      </dl>
      {pending.length > 0 && (
        <Button className="mt-3 w-full" variant="outline"
          disabled={runDepreciation.isPending}
          onClick={() => runDepreciation.mutate()}>
          Ghi khấu hao đến hạn
        </Button>
      )}
      <div className="mt-3 max-h-56 overflow-auto text-[12px]">
        <div className="grid grid-cols-4 gap-2 py-1 text-muted-foreground">
          <span>Kỳ</span><span>Ngày</span>
          <span className="text-right">Khấu hao</span>
          <span className="text-right">Còn lại</span>
        </div>
        {schedule.slice(0, 24).map((r) => (
          <div key={r.index}
            className={`grid grid-cols-4 gap-2 py-0.5 ${r.status === "posted" ? "text-muted-foreground" : ""}`}>
            <span className="font-mono">{r.index}</span>
            <span>{r.scheduleDate}</span>
            <span className="text-right font-mono">{fmt(r.amount)}</span>
            <span className="text-right font-mono">{fmt(r.netBookValueAfter)}</span>
          </div>
        ))}
      </div>
      {events.length > 0 && (
        <div className="mt-3 border-t border-border pt-2">
          <h3 className="pb-1 text-[12px] font-semibold">Lịch sử tài sản</h3>
          <ul className="space-y-1 text-[12px] text-muted-foreground">
            {events.slice(-6).map((e, i) => (
              <li key={i}>{e.event_date} · {e.event_type}
                {e.amount ? ` · ${fmt(e.amount)}` : ""}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
