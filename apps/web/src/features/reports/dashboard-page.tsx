"use client";
import { DataSkeleton, EmptyState, ErrorState, PageHeader } from "@hass/ui";
import { useQuery } from "@tanstack/react-query";
import { LayoutDashboard } from "lucide-react";
import { apiFetch, ApiClientError } from "../../lib/api";
import { CompanySelect, formatMoney, useCompanySelection } from "../accounting/shared";

interface Card { key: string; label: string; value: string; kind: "money" | "count" }
interface Point {
  period: string; revenue: string; expense: string;
  revenuePercent: string; expensePercent: string;
}

/** M9-T05: trang chủ dashboard — thẻ số và biểu đồ từ API, lọc theo vai trò ở server. */
export function DashboardPage() {
  const { companies, companyId, setCompanyId } = useCompanySelection();
  const query = useQuery({
    queryKey: ["dashboard", companyId],
    enabled: !!companyId,
    queryFn: async () => (await apiFetch<{ cards: Card[]; chart: Point[] }>(
      `/api/dashboard?companyId=${companyId}`)).data,
  });
  const data = query.data;
  return (
    <>
      <PageHeader title="Trang chủ" description="Chỉ số vận hành từ sổ sách thật, theo vai trò của bạn"
        actions={<CompanySelect companies={companies} companyId={companyId} onChange={setCompanyId} />} />
      <div className="px-4 py-4">
        {query.isLoading || !companyId ? <DataSkeleton />
          : query.isError ? <ErrorState message={(query.error as ApiClientError).message}
              onRetry={() => void query.refetch()} />
          : !data || data.cards.length === 0 ? <EmptyState icon={LayoutDashboard}
              title="Chưa có chỉ số cho vai trò của bạn. Chọn một mục ở thanh bên hoặc nhấn ⌘K." />
          : (
            <>
              <div className="grid grid-cols-2 gap-3 pb-6 lg:grid-cols-4">
                {data.cards.map((card) => (
                  <section key={card.key} className="rounded-[10px] border border-border p-3">
                    <p className="text-[12px] text-muted-foreground">{card.label}</p>
                    <p className="pt-1 font-mono text-[18px] font-semibold">
                      {card.kind === "money" ? formatMoney(card.value) : card.value}
                    </p>
                  </section>
                ))}
              </div>
              {data.chart.length > 0 && (
                <section aria-label="Doanh thu và chi phí theo tháng">
                  <h2 className="pb-2 text-[14px] font-semibold">Doanh thu / chi phí theo tháng</h2>
                  <div className="flex items-end gap-3">
                    {data.chart.map((point) => (
                      <div key={point.period} className="flex flex-col items-center gap-1">
                        <div className="flex h-32 items-end gap-1">
                          <div title={`Doanh thu ${point.period}: ${formatMoney(point.revenue)}`}
                            className="w-3 rounded-t bg-[#5E6AD2]"
                            style={{ height: `${point.revenuePercent}%` }} />
                          <div title={`Chi phí ${point.period}: ${formatMoney(point.expense)}`}
                            className="w-3 rounded-t bg-[#D64545]"
                            style={{ height: `${point.expensePercent}%` }} />
                        </div>
                        <span className="font-mono text-[11px] text-muted-foreground">{point.period}</span>
                      </div>
                    ))}
                  </div>
                  <p className="pt-2 text-[12px] text-muted-foreground">
                    <span className="text-[#5E6AD2]">■</span> Doanh thu{" "}
                    <span className="text-[#D64545]">■</span> Chi phí
                  </p>
                </section>
              )}
            </>
          )}
      </div>
    </>
  );
}
