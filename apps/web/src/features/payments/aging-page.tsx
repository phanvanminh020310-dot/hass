"use client";
import {
  DataSkeleton, EmptyState, ErrorState, Input, Label, PageHeader, ReportTable,
} from "@hass/ui";
import { useQuery } from "@tanstack/react-query";
import { CalendarClock } from "lucide-react";
import { useState } from "react";
import { apiFetch, ApiClientError } from "../../lib/api";
import { CompanySelect, formatMoney, useCompanySelection } from "../accounting/shared";

interface AgingSummary {
  partyType: string; partyId: string; currency: string;
  buckets: Record<string, string>; total: string;
}
interface AgingData {
  asOfDate: string; summary: AgingSummary[];
  totals: { buckets: Record<string, string>; total: string };
}
const BUCKETS = ["0-30", "31-60", "61-90", "90+"] as const;
const num = "px-2 py-1.5 text-right font-mono text-[12px]";

/** Tuổi nợ AR/AP (M5-T08): bucket do máy chủ tính từ payment ledger (P1). */
export function AgingPage() {
  const { companies, companyId, setCompanyId } = useCompanySelection();
  const [asOfDate, setAsOfDate] = useState(() => new Date().toISOString().slice(0, 10));
  const report = useQuery({
    queryKey: ["aging", companyId, asOfDate],
    enabled: !!companyId && !!asOfDate,
    queryFn: async () => (await apiFetch<AgingData>(
      `/api/payments/aging?companyId=${companyId}&asOfDate=${asOfDate}`)).data,
  });
  const data = report.data;
  return (
    <>
      <PageHeader title="Tuổi nợ AR/AP"
        description="Công nợ theo ngày quá hạn, từ sổ cái thanh toán"
        actions={<>
          <CompanySelect companies={companies} companyId={companyId}
            onChange={setCompanyId} />
          <div className="flex items-center gap-2">
            <Label htmlFor="as-of">Tính đến ngày</Label>
            <Input id="as-of" aria-label="Tính đến ngày" type="date" className="w-40"
              value={asOfDate} onChange={(e) => setAsOfDate(e.target.value)} />
          </div>
        </>} />
      <div className="px-4 py-4">
        {report.isLoading || !companyId ? <DataSkeleton />
          : report.isError ? <ErrorState
              message={(report.error as ApiClientError).message}
              onRetry={() => void report.refetch()} />
          : !data || data.summary.length === 0 ? (
            <EmptyState icon={CalendarClock}
              title="Không còn công nợ phải thu/phải trả tại ngày đã chọn." />
          ) : (
            <ReportTable label="Tuổi nợ AR/AP">
              <thead>
                <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                  <th className="px-2 py-1.5">Đối tác</th>
                  <th className="px-2 py-1.5">Loại</th>
                  {BUCKETS.map((b) => (
                    <th key={b} className="px-2 py-1.5 text-right">{b} ngày</th>
                  ))}
                  <th className="px-2 py-1.5 text-right">Tổng</th>
                </tr>
              </thead>
              <tbody>
                {data.summary.map((row) => (
                  <tr key={`${row.partyType}-${row.partyId}-${row.currency}`}
                    className="border-b border-border/60 hover:bg-surface-subtle">
                    <td className="px-2 py-1.5">{row.partyId}</td>
                    <td className="px-2 py-1.5 text-muted-foreground">
                      {row.partyType === "Customer" ? "Phải thu" : "Phải trả"}
                    </td>
                    {BUCKETS.map((b) => (
                      <td key={b} className={num}>{formatMoney(row.buckets[b] ?? "0")}</td>
                    ))}
                    <td className={`${num} font-semibold`}>{formatMoney(row.total)}</td>
                  </tr>
                ))}
                <tr className="border-t border-border-strong font-semibold">
                  <td className="px-2 py-1.5" colSpan={2}>Tổng cộng</td>
                  {BUCKETS.map((b) => (
                    <td key={b} className={num}>{formatMoney(data.totals.buckets[b] ?? "0")}</td>
                  ))}
                  <td className={num}>{formatMoney(data.totals.total)}</td>
                </tr>
              </tbody>
            </ReportTable>
          )}
      </div>
    </>
  );
}
