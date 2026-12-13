"use client";
import { DataSkeleton, EmptyState, ErrorState, Input, PageHeader, ReportTable } from "@hass/ui";
import { useQuery } from "@tanstack/react-query";
import { BookOpenCheck, Scale } from "lucide-react";
import { useState } from "react";
import { apiFetch, ApiClientError } from "../../lib/api";
import { CompanySelect, formatMoney, useCompanySelection } from "./shared";

interface GLRow {
  id: string; postingDate: string; accountNumber: string; accountName: string;
  debit: string; credit: string; balance: string; voucherType: string; voucherId: string;
  cancelled: boolean;
}
interface TBRow {
  accountId: string; accountNumber: string; accountName: string; isGroup: boolean; depth: number;
  openingDebit: string; openingCredit: string; debit: string; credit: string;
  closingDebit: string; closingCredit: string;
}
interface TBData {
  rows: TBRow[];
  totals: Record<string, string>;
  glCheck: { balanced: boolean; glDebit: string; glCredit: string };
}

function PeriodInputs({ fromDate, toDate, setFromDate, setToDate }: {
  fromDate: string; toDate: string; setFromDate: (v: string) => void; setToDate: (v: string) => void;
}) {
  return (
    <>
      <Input aria-label="Từ ngày" type="date" className="w-40" value={fromDate}
        onChange={(e) => setFromDate(e.target.value)} />
      <Input aria-label="Đến ngày" type="date" className="w-40" value={toDate}
        onChange={(e) => setToDate(e.target.value)} />
    </>
  );
}
const num = "px-2 py-1.5 text-right font-mono text-[12px]";

export function GeneralLedgerPage() {
  const { companies, companyId, setCompanyId } = useCompanySelection();
  const [fromDate, setFromDate] = useState("2026-01-01");
  const [toDate, setToDate] = useState("2026-12-31");
  const report = useQuery({
    queryKey: ["gl", companyId, fromDate, toDate],
    enabled: !!companyId,
    queryFn: async () => (await apiFetch<{ rows: GLRow[] }>(
      `/api/accounting/reports/general-ledger?companyId=${companyId}&fromDate=${fromDate}&toDate=${toDate}`)).data,
  });
  const rows = report.data?.rows ?? [];
  return (
    <>
      <PageHeader title="Sổ cái" description="Bút toán đã ghi sổ, số dư lũy kế do máy chủ tính"
        actions={<>
          <CompanySelect companies={companies} companyId={companyId} onChange={setCompanyId} />
          <PeriodInputs fromDate={fromDate} toDate={toDate} setFromDate={setFromDate} setToDate={setToDate} />
        </>} />
      <div className="px-4 py-4">
        {report.isLoading || !companyId ? <DataSkeleton />
          : report.isError ? <ErrorState message={(report.error as ApiClientError).message}
              onRetry={() => void report.refetch()} />
          : rows.length === 0 ? <EmptyState icon={BookOpenCheck}
              title="Chưa có bút toán nào trong kỳ. Tạo bút toán và ghi sổ để xem sổ cái." />
          : (
            <ReportTable label="Sổ cái">
              <thead>
                <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                  <th className="px-2 py-1.5">Ngày</th><th className="px-2 py-1.5">Tài khoản</th>
                  <th className="px-2 py-1.5">Chứng từ</th>
                  <th className="px-2 py-1.5 text-right">Nợ</th>
                  <th className="px-2 py-1.5 text-right">Có</th>
                  <th className="px-2 py-1.5 text-right">Số dư</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} className="border-b border-border/60 hover:bg-surface-subtle">
                    <td className="px-2 py-1.5 font-mono text-[12px]">{row.postingDate}</td>
                    <td className="px-2 py-1.5"><span className="font-mono text-[12px] text-muted-foreground">{row.accountNumber}</span> {row.accountName}</td>
                    <td className="px-2 py-1.5 font-mono text-[12px]">{row.voucherId}{row.cancelled ? " (đã hủy)" : ""}</td>
                    <td className={num}>{formatMoney(row.debit)}</td>
                    <td className={num}>{formatMoney(row.credit)}</td>
                    <td className={num}>{formatMoney(row.balance)}</td>
                  </tr>
                ))}
              </tbody>
            </ReportTable>
          )}
      </div>
    </>
  );
}

export function TrialBalancePage() {
  const { companies, companyId, setCompanyId } = useCompanySelection();
  const [fromDate, setFromDate] = useState("2026-01-01");
  const [toDate, setToDate] = useState("2026-12-31");
  const report = useQuery({
    queryKey: ["tb", companyId, fromDate, toDate],
    enabled: !!companyId,
    queryFn: async () => (await apiFetch<TBData>(
      `/api/accounting/reports/trial-balance?companyId=${companyId}&fromDate=${fromDate}&toDate=${toDate}`)).data,
  });
  const data = report.data;
  const hasMovement = (data?.rows ?? []).some((r) => !r.isGroup &&
    (Number(r.openingDebit) || Number(r.openingCredit) || Number(r.debit) || Number(r.credit)));
  return (
    <>
      <PageHeader title="Cân đối phát sinh" description="Đầu kỳ, phát sinh và cuối kỳ từ bản chiếu số dư, đối chiếu sổ cái"
        actions={<>
          <CompanySelect companies={companies} companyId={companyId} onChange={setCompanyId} />
          <PeriodInputs fromDate={fromDate} toDate={toDate} setFromDate={setFromDate} setToDate={setToDate} />
        </>} />
      <div className="px-4 py-4">
        {report.isLoading || !companyId ? <DataSkeleton />
          : report.isError ? <ErrorState message={(report.error as ApiClientError).message}
              onRetry={() => void report.refetch()} />
          : !hasMovement ? <EmptyState icon={Scale}
              title="Chưa có phát sinh trong kỳ. Ghi sổ bút toán để xem cân đối phát sinh." />
          : data && (
            <>
              <p className="pb-2 text-[13px] text-muted-foreground" role="status">
                {data.glCheck.balanced
                  ? "Đối chiếu sổ cái: khớp"
                  : `Đối chiếu sổ cái: LỆCH (GL Nợ ${formatMoney(data.glCheck.glDebit)}, Có ${formatMoney(data.glCheck.glCredit)})`}
              </p>
              <ReportTable label="Cân đối phát sinh">
                <thead>
                  <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                    <th className="px-2 py-1.5">Tài khoản</th>
                    <th className="px-2 py-1.5 text-right">Đầu kỳ Nợ</th>
                    <th className="px-2 py-1.5 text-right">Đầu kỳ Có</th>
                    <th className="px-2 py-1.5 text-right">Phát sinh Nợ</th>
                    <th className="px-2 py-1.5 text-right">Phát sinh Có</th>
                    <th className="px-2 py-1.5 text-right">Cuối kỳ Nợ</th>
                    <th className="px-2 py-1.5 text-right">Cuối kỳ Có</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((row) => (
                    <tr key={row.accountId} className="border-b border-border/60 hover:bg-surface-subtle">
                      <td className="px-2 py-1.5" style={{ paddingLeft: 8 + (row.depth - 1) * 16 }}>
                        <span className="font-mono text-[12px] text-muted-foreground">{row.accountNumber}</span>{" "}
                        <span className={row.isGroup ? "font-semibold" : ""}>{row.accountName}</span>
                      </td>
                      <td className={num}>{formatMoney(row.openingDebit)}</td>
                      <td className={num}>{formatMoney(row.openingCredit)}</td>
                      <td className={num}>{formatMoney(row.debit)}</td>
                      <td className={num}>{formatMoney(row.credit)}</td>
                      <td className={num}>{formatMoney(row.closingDebit)}</td>
                      <td className={num}>{formatMoney(row.closingCredit)}</td>
                    </tr>
                  ))}
                  <tr className="border-t border-border-strong font-semibold">
                    <td className="px-2 py-1.5">Tổng cộng</td>
                    <td className={num}>{formatMoney(data.totals["openingDebit"] ?? "0")}</td>
                    <td className={num}>{formatMoney(data.totals["openingCredit"] ?? "0")}</td>
                    <td className={num}>{formatMoney(data.totals["debit"] ?? "0")}</td>
                    <td className={num}>{formatMoney(data.totals["credit"] ?? "0")}</td>
                    <td className={num}>{formatMoney(data.totals["closingDebit"] ?? "0")}</td>
                    <td className={num}>{formatMoney(data.totals["closingCredit"] ?? "0")}</td>
                  </tr>
                </tbody>
              </ReportTable>
            </>
          )}
      </div>
    </>
  );
}
