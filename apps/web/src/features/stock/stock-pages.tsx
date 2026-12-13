"use client";
import {
  Button, DataSkeleton, EmptyState, ErrorState, Input, Label, PageHeader,
  ReportTable,
} from "@hass/ui";
import { useQuery } from "@tanstack/react-query";
import { Boxes, ClipboardList, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { apiFetch, ApiClientError } from "../../lib/api";
import {
  CompanySelect, formatMoney, useCompanySelection,
} from "../accounting/shared";

const num = "px-2 py-1.5 text-right font-mono text-[12px]";
const head = "border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground";
const rowCls = "border-b border-border/60 hover:bg-surface-subtle";

interface BinRow {
  itemCode: string; itemName: string; warehouseCode: string; qty: string;
  stockValue: string; valuationRate: string; projectedQty: string;
  orderedQty: string;
}
interface RepostJob { id: string; voucherId: string; affectedCount: number }

/** Banner job repost đang chạy (§4.7 bước 5): chứng từ ở trạng thái reposting. */
function RepostBanner() {
  const jobs = useQuery({
    queryKey: ["repost-jobs"],
    queryFn: async () => (await apiFetch<RepostJob[]>(
      "/api/stock/repost-jobs?status=reposting")).data,
  });
  if (!jobs.data || jobs.data.length === 0) return null;
  return (
    <div className="mx-4 mt-4 flex items-center gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-[13px]">
      <TriangleAlert className="h-4 w-4 text-warning" />
      <span>
        Đang tính lại giá vốn (reposting) cho {jobs.data.length} chứng từ:{" "}
        {jobs.data.map((j) => `${j.voucherId} (${j.affectedCount} dòng)`).join(", ")}
      </span>
    </div>
  );
}

/** Bin view: tồn thực, giá trị, giá vốn, projected qty theo item+kho (server tính). */
export function BinPage() {
  const { companies, companyId, setCompanyId } = useCompanySelection();
  const report = useQuery({
    queryKey: ["stock-bins", companyId],
    enabled: !!companyId,
    queryFn: async () => (await apiFetch<BinRow[]>(
      `/api/stock/bins?companyId=${companyId}`)).data,
  });
  const rows = report.data ?? [];
  return (
    <>
      <PageHeader title="Tồn kho theo kho"
        description="Số lượng, giá trị và giá vốn bình quân từ sổ cái kho"
        actions={<CompanySelect companies={companies} companyId={companyId}
          onChange={setCompanyId} />} />
      <RepostBanner />
      <div className="px-4 py-4">
        {report.isLoading || !companyId ? <DataSkeleton />
          : report.isError ? <ErrorState
              message={(report.error as ApiClientError).message}
              onRetry={() => void report.refetch()} />
          : rows.length === 0 ? (
            <EmptyState icon={Boxes}
              title="Chưa có tồn kho. Tạo phiếu nhập kho để bắt đầu." />
          ) : (
            <ReportTable label="Tồn kho theo kho">
              <thead><tr className={head}>
                <th className="px-2 py-1.5">Mặt hàng</th>
                <th className="px-2 py-1.5">Kho</th>
                <th className="px-2 py-1.5 text-right">Tồn thực</th>
                <th className="px-2 py-1.5 text-right">Đã đặt (MR)</th>
                <th className="px-2 py-1.5 text-right">Projected</th>
                <th className="px-2 py-1.5 text-right">Giá vốn</th>
                <th className="px-2 py-1.5 text-right">Giá trị tồn</th>
              </tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.itemCode}-${r.warehouseCode}`} className={rowCls}>
                    <td className="px-2 py-1.5">
                      <span className="font-mono text-[12px]">{r.itemCode}</span>
                      <span className="text-muted-foreground"> {r.itemName}</span>
                    </td>
                    <td className="px-2 py-1.5">{r.warehouseCode}</td>
                    <td className={num}>{formatMoney(r.qty)}</td>
                    <td className={num}>{formatMoney(r.orderedQty)}</td>
                    <td className={num}>{formatMoney(r.projectedQty)}</td>
                    <td className={num}>{formatMoney(r.valuationRate)}</td>
                    <td className={`${num} font-semibold`}>
                      {formatMoney(r.stockValue)}</td>
                  </tr>
                ))}
              </tbody>
            </ReportTable>
          )}
      </div>
    </>
  );
}

interface BalanceData {
  rows: BinRow[]; totals: { qty: string; stockValue: string };
}
interface LedgerRow {
  id: string; postingDate: string | null; itemCode: string;
  warehouseCode: string; actualQty: string; valuationRate: string;
  qtyAfterTransaction: string; stockValue: string; cost: string;
  voucherType: string; voucherId: string; batchId: string | null;
}
interface AgeingData {
  rows: { itemCode: string; warehouseCode: string;
    buckets: Record<string, { qty: string; value: string }> }[];
  totals: Record<string, { qty: string; value: string }>;
}
const BUCKETS = ["0-30", "31-60", "61-90", "90+"] as const;
type Tab = "balance" | "ledger" | "ageing";

/** Báo cáo kho: Stock Balance / Stock Ledger / Stock Ageing (server tính, P1). */
export function StockReportsPage() {
  const { companies, companyId, setCompanyId } = useCompanySelection();
  const [tab, setTab] = useState<Tab>("balance");
  const [asOfDate, setAsOfDate] = useState(
    () => new Date().toISOString().slice(0, 10));
  const balance = useQuery({
    queryKey: ["stock-balance", companyId, asOfDate],
    enabled: !!companyId && tab === "balance",
    queryFn: async () => (await apiFetch<BalanceData>(
      `/api/stock/reports/balance?companyId=${companyId}&asOfDate=${asOfDate}`)).data,
  });
  const ledger = useQuery({
    queryKey: ["stock-ledger", companyId],
    enabled: !!companyId && tab === "ledger",
    queryFn: async () => (await apiFetch<{ rows: LedgerRow[] }>(
      `/api/stock/reports/ledger?companyId=${companyId}`)).data,
  });
  const ageing = useQuery({
    queryKey: ["stock-ageing", companyId, asOfDate],
    enabled: !!companyId && tab === "ageing",
    queryFn: async () => (await apiFetch<AgeingData>(
      `/api/stock/reports/ageing?companyId=${companyId}&asOfDate=${asOfDate}`)).data,
  });
  const active = tab === "balance" ? balance : tab === "ledger" ? ledger : ageing;
  const tabs: { key: Tab; label: string }[] = [
    { key: "balance", label: "Tồn kho (Balance)" },
    { key: "ledger", label: "Sổ kho" },
    { key: "ageing", label: "Tuổi tồn kho" },
  ];
  return (
    <>
      <PageHeader title="Báo cáo kho"
        description="Stock Balance, Stock Ledger và Stock Ageing từ sổ cái kho"
        actions={<>
          <CompanySelect companies={companies} companyId={companyId}
            onChange={setCompanyId} />
          <div className="flex items-center gap-2">
            <Label htmlFor="as-of">Tính đến ngày</Label>
            <Input id="as-of" aria-label="Tính đến ngày" type="date"
              className="w-40" value={asOfDate}
              onChange={(e) => setAsOfDate(e.target.value)} />
          </div>
        </>} />
      <RepostBanner />
      <div className="flex gap-1 px-4 pt-4">
        {tabs.map((t) => (
          <Button key={t.key} size="sm"
            variant={tab === t.key ? "default" : "ghost"}
            onClick={() => setTab(t.key)}>{t.label}</Button>
        ))}
      </div>
      <div className="px-4 py-4">
        {active.isLoading || !companyId ? <DataSkeleton />
          : active.isError ? <ErrorState
              message={(active.error as ApiClientError).message}
              onRetry={() => void active.refetch()} />
          : tab === "balance" ? (
            !balance.data || balance.data.rows.length === 0 ? (
              <EmptyState icon={ClipboardList} title="Chưa có tồn kho tại ngày đã chọn." />
            ) : (
              <ReportTable label="Stock Balance">
                <thead><tr className={head}>
                  <th className="px-2 py-1.5">Mặt hàng</th>
                  <th className="px-2 py-1.5">Kho</th>
                  <th className="px-2 py-1.5 text-right">Số lượng</th>
                  <th className="px-2 py-1.5 text-right">Giá vốn</th>
                  <th className="px-2 py-1.5 text-right">Giá trị</th>
                </tr></thead>
                <tbody>
                  {balance.data.rows.map((r) => (
                    <tr key={`${r.itemCode}-${r.warehouseCode}`} className={rowCls}>
                      <td className="px-2 py-1.5 font-mono text-[12px]">{r.itemCode}</td>
                      <td className="px-2 py-1.5">{r.warehouseCode}</td>
                      <td className={num}>{formatMoney(r.qty)}</td>
                      <td className={num}>{formatMoney(r.valuationRate)}</td>
                      <td className={num}>{formatMoney(r.stockValue)}</td>
                    </tr>
                  ))}
                  <tr className="border-t border-border-strong font-semibold">
                    <td className="px-2 py-1.5" colSpan={2}>Tổng cộng</td>
                    <td className={num}>{formatMoney(balance.data.totals.qty)}</td>
                    <td className={num}>—</td>
                    <td className={num}>{formatMoney(balance.data.totals.stockValue)}</td>
                  </tr>
                </tbody>
              </ReportTable>
            )
          ) : tab === "ledger" ? (
            !ledger.data || ledger.data.rows.length === 0 ? (
              <EmptyState icon={ClipboardList} title="Chưa có giao dịch kho." />
            ) : (
              <ReportTable label="Stock Ledger">
                <thead><tr className={head}>
                  <th className="px-2 py-1.5">Ngày</th>
                  <th className="px-2 py-1.5">Mặt hàng</th>
                  <th className="px-2 py-1.5">Kho</th>
                  <th className="px-2 py-1.5">Chứng từ</th>
                  <th className="px-2 py-1.5 text-right">Số lượng</th>
                  <th className="px-2 py-1.5 text-right">Giá vốn xuất</th>
                  <th className="px-2 py-1.5 text-right">Tồn sau</th>
                  <th className="px-2 py-1.5 text-right">Giá trị sau</th>
                </tr></thead>
                <tbody>
                  {ledger.data.rows.map((r) => (
                    <tr key={r.id} className={rowCls}>
                      <td className="px-2 py-1.5">{r.postingDate ?? "—"}</td>
                      <td className="px-2 py-1.5 font-mono text-[12px]">{r.itemCode}</td>
                      <td className="px-2 py-1.5">{r.warehouseCode}</td>
                      <td className="px-2 py-1.5 text-muted-foreground">
                        {r.voucherType} {r.voucherId}
                        {r.batchId ? ` · Lô ${r.batchId}` : ""}</td>
                      <td className={num}>{formatMoney(r.actualQty)}</td>
                      <td className={num}>{formatMoney(r.cost)}</td>
                      <td className={num}>{formatMoney(r.qtyAfterTransaction)}</td>
                      <td className={num}>{formatMoney(r.stockValue)}</td>
                    </tr>
                  ))}
                </tbody>
              </ReportTable>
            )
          ) : (
            !ageing.data || ageing.data.rows.length === 0 ? (
              <EmptyState icon={ClipboardList} title="Chưa có tồn kho để xếp tuổi." />
            ) : (
              <ReportTable label="Stock Ageing">
                <thead><tr className={head}>
                  <th className="px-2 py-1.5">Mặt hàng</th>
                  <th className="px-2 py-1.5">Kho</th>
                  {BUCKETS.map((b) => (
                    <th key={b} className="px-2 py-1.5 text-right">{b} ngày</th>
                  ))}
                </tr></thead>
                <tbody>
                  {ageing.data.rows.map((r) => (
                    <tr key={`${r.itemCode}-${r.warehouseCode}`} className={rowCls}>
                      <td className="px-2 py-1.5 font-mono text-[12px]">{r.itemCode}</td>
                      <td className="px-2 py-1.5">{r.warehouseCode}</td>
                      {BUCKETS.map((b) => (
                        <td key={b} className={num}>
                          {formatMoney(r.buckets[b]?.value ?? "0")}
                          <span className="text-muted-foreground">
                            {" "}({formatMoney(r.buckets[b]?.qty ?? "0")})</span>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </ReportTable>
            )
          )}
      </div>
    </>
  );
}
