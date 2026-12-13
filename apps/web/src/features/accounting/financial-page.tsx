"use client";
import { Button, DataSkeleton, EmptyState, ErrorState, Input, PageHeader, ReportTable } from "@hass/ui";
import { useQuery } from "@tanstack/react-query";
import { Landmark } from "lucide-react";
import { useState } from "react";
import { apiFetch, ApiClientError } from "../../lib/api";
import { CompanySelect, formatMoney, useCompanySelection } from "./shared";

interface Row { accountId: string; accountNumber: string; accountName: string; isGroup: boolean; depth: number; amount: string }
interface PL { incomeRows: Row[]; expenseRows: Row[]; totalIncome: string; totalExpense: string; netProfit: string; glCheck: { balanced: boolean } }
interface BS { assetRows: Row[]; liabilityRows: Row[]; equityRows: Row[]; totalAssets: string; totalLiabilities: string; totalEquity: string; currentEarnings: string; totalLiabilitiesAndEquity: string; balanced: boolean; glCheck: { balanced: boolean } }
interface PLComparative {
  previousFromDate: string; previousToDate: string;
  variance: { income: string; incomePercent: string | null; netProfit: string; netProfitPercent: string | null };
}
interface CF { operating: string; investing: string; financing: string; netChange: string; openingCash: string; closingCash: string; reconciled: boolean }

const num = "px-2 py-1.5 text-right font-mono text-[12px]";
function Section({ title, rows, totalLabel, total }: { title: string; rows: Row[]; totalLabel: string; total: string }) {
  return (
    <section className="pb-5">
      <h2 className="pb-1 text-[14px] font-semibold">{title}</h2>
      <ReportTable label={title}>
        <tbody>
          {rows.map((row) => (
            <tr key={row.accountId} className="border-b border-border/60 hover:bg-surface-subtle">
              <td className="px-2 py-1.5" style={{ paddingLeft: 8 + (row.depth - 1) * 16 }}>
                <span className="font-mono text-[12px] text-muted-foreground">{row.accountNumber}</span>{" "}
                <span className={row.isGroup ? "font-semibold" : ""}>{row.accountName}</span>
              </td>
              <td className={num}>{formatMoney(row.amount)}</td>
            </tr>
          ))}
          <tr className="border-t border-border-strong font-semibold">
            <td className="px-2 py-1.5">{totalLabel}</td>
            <td className={num}>{formatMoney(total)}</td>
          </tr>
        </tbody>
      </ReportTable>
    </section>
  );
}

/** M9-T01: P&L / Bảng cân đối / Lưu chuyển tiền — mọi số do máy chủ tính (P1). */
export function FinancialReportsPage() {
  const { companies, companyId, setCompanyId } = useCompanySelection();
  const [fromDate, setFromDate] = useState("2026-01-01");
  const [toDate, setToDate] = useState("2026-12-31");
  const [tab, setTab] = useState<"pl" | "bs" | "cf">("pl");
  const pl = useQuery({
    queryKey: ["pl", companyId, fromDate, toDate], enabled: !!companyId && tab === "pl",
    queryFn: async () => (await apiFetch<PL>(
      `/api/accounting/reports/profit-loss?companyId=${companyId}&fromDate=${fromDate}&toDate=${toDate}`)).data,
  });
  const plCmp = useQuery({
    queryKey: ["pl-cmp", companyId, fromDate, toDate], enabled: !!companyId && tab === "pl",
    queryFn: async () => (await apiFetch<PLComparative>(
      `/api/accounting/reports/profit-loss/comparative?companyId=${companyId}&fromDate=${fromDate}&toDate=${toDate}`)).data,
  });
  const bs = useQuery({
    queryKey: ["bs", companyId, toDate], enabled: !!companyId && tab === "bs",
    queryFn: async () => (await apiFetch<BS>(
      `/api/accounting/reports/balance-sheet?companyId=${companyId}&asOfDate=${toDate}`)).data,
  });
  const cf = useQuery({
    queryKey: ["cf", companyId, fromDate, toDate], enabled: !!companyId && tab === "cf",
    queryFn: async () => (await apiFetch<CF>(
      `/api/accounting/reports/cash-flow?companyId=${companyId}&fromDate=${fromDate}&toDate=${toDate}`)).data,
  });
  const active = tab === "pl" ? pl : tab === "bs" ? bs : cf;
  const empty = (tab === "pl" && pl.data?.totalIncome === "0.0000" && pl.data?.totalExpense === "0.0000")
    || (tab === "bs" && bs.data?.totalAssets === "0.0000")
    || (tab === "cf" && cf.data?.netChange === "0.0000" && cf.data?.closingCash === "0.0000");
  return (
    <>
      <PageHeader title="Báo cáo tài chính" description="Kết quả kinh doanh, bảng cân đối và lưu chuyển tiền từ bản chiếu số dư"
        actions={<>
          <CompanySelect companies={companies} companyId={companyId} onChange={setCompanyId} />
          <Input aria-label="Từ ngày" type="date" className="w-40" value={fromDate}
            onChange={(e) => setFromDate(e.target.value)} />
          <Input aria-label="Đến ngày" type="date" className="w-40" value={toDate}
            onChange={(e) => setToDate(e.target.value)} />
        </>} />
      <div className="flex gap-1 px-4 pt-3" role="tablist" aria-label="Loại báo cáo">
        {([["pl", "Kết quả kinh doanh"], ["bs", "Bảng cân đối kế toán"], ["cf", "Lưu chuyển tiền tệ"]] as const).map(([key, label]) => (
          <Button key={key} size="sm" variant={tab === key ? "default" : "ghost"}
            onClick={() => setTab(key)}>{label}</Button>
        ))}
      </div>
      <div className="px-4 py-4">
        {active.isLoading || !companyId ? <DataSkeleton />
          : active.isError ? <ErrorState message={(active.error as ApiClientError).message}
              onRetry={() => void active.refetch()} />
          : empty ? <EmptyState icon={Landmark}
              title="Chưa có phát sinh trong kỳ. Ghi sổ chứng từ để xem báo cáo tài chính." />
          : tab === "pl" && pl.data ? (
            <>
              <p className="pb-2 text-[13px] text-muted-foreground" role="status">
                {pl.data.glCheck.balanced ? "Đối chiếu sổ cái: khớp" : "Đối chiếu sổ cái: LỆCH"}
              </p>
              <Section title="Doanh thu" rows={pl.data.incomeRows} totalLabel="Tổng doanh thu" total={pl.data.totalIncome} />
              <Section title="Chi phí" rows={pl.data.expenseRows} totalLabel="Tổng chi phí" total={pl.data.totalExpense} />
              {plCmp.data && (
                <p className="pb-3 text-[13px] text-muted-foreground">
                  So với kỳ trước ({plCmp.data.previousFromDate} → {plCmp.data.previousToDate}):
                  doanh thu {formatMoney(plCmp.data.variance.income)}
                  {plCmp.data.variance.incomePercent ? ` (${plCmp.data.variance.incomePercent}%)` : ""},
                  lợi nhuận {formatMoney(plCmp.data.variance.netProfit)}
                  {plCmp.data.variance.netProfitPercent ? ` (${plCmp.data.variance.netProfitPercent}%)` : ""}
                </p>
              )}
              <p className="text-[14px] font-semibold">Lợi nhuận thuần: <span className="font-mono">{formatMoney(pl.data.netProfit)}</span></p>
            </>
          ) : tab === "bs" && bs.data ? (
            <>
              <p className="pb-2 text-[13px] text-muted-foreground" role="status">
                {bs.data.balanced ? "Bảng cân đối: cân (tài sản = nợ + vốn)" : "Bảng cân đối: LỆCH"}
                {bs.data.glCheck.balanced ? " · Đối chiếu sổ cái: khớp" : " · Đối chiếu sổ cái: LỆCH"}
              </p>
              <Section title="Tài sản" rows={bs.data.assetRows} totalLabel="Tổng tài sản" total={bs.data.totalAssets} />
              <Section title="Nợ phải trả" rows={bs.data.liabilityRows} totalLabel="Tổng nợ phải trả" total={bs.data.totalLiabilities} />
              <Section title="Vốn chủ sở hữu" rows={bs.data.equityRows} totalLabel="Tổng vốn chủ sở hữu" total={bs.data.totalEquity} />
              <p className="text-[13px]">Lãi kỳ chưa kết chuyển: <span className="font-mono">{formatMoney(bs.data.currentEarnings)}</span>
                {" · "}Tổng nguồn vốn: <span className="font-mono font-semibold">{formatMoney(bs.data.totalLiabilitiesAndEquity)}</span></p>
            </>
          ) : tab === "cf" && cf.data ? (
            <>
              <p className="pb-2 text-[13px] text-muted-foreground" role="status">
                {cf.data.reconciled ? "Đối soát biến động tiền: khớp" : "Đối soát biến động tiền: LỆCH"}
              </p>
              <ReportTable label="Lưu chuyển tiền tệ">
                <tbody>
                  {([["Hoạt động kinh doanh", cf.data.operating], ["Hoạt động đầu tư", cf.data.investing],
                    ["Hoạt động tài trợ", cf.data.financing], ["Biến động tiền thuần", cf.data.netChange],
                    ["Tiền đầu kỳ", cf.data.openingCash], ["Tiền cuối kỳ", cf.data.closingCash]] as const).map(([label, value]) => (
                    <tr key={label} className="border-b border-border/60 hover:bg-surface-subtle">
                      <td className="px-2 py-1.5">{label}</td>
                      <td className={num}>{formatMoney(value)}</td>
                    </tr>
                  ))}
                </tbody>
              </ReportTable>
            </>
          ) : null}
      </div>
    </>
  );
}
