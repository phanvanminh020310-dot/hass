"use client";
import {
  Button, DataSkeleton, EmptyState, ErrorState, Input, Label, PageHeader,
  ReportTable, Select,
} from "@hass/ui";
import { useMutation } from "@tanstack/react-query";
import { Split, Wallet } from "lucide-react";
import { useState } from "react";
import { apiFetch, ApiClientError } from "../../lib/api";
import type { DocRecord } from "../../lib/types";
import { CompanySelect, formatMoney, useCompanySelection } from "../accounting/shared";

interface PreviewInvoice {
  voucherType: string; voucherId: string; outstanding: string;
  dueDate: string; postingDate: string; grandTotal: string; currency: string;
}
interface Preview {
  invoices: PreviewInvoice[];
  allocations: { voucherType: string; voucherId: string;
    allocated: string; remainingOutstanding: string }[];
  totalAllocated: string; unallocated: string;
}

/**
 * Màn phân bổ thanh toán (M5-T08): phân bổ tính ở server (P1),
 * frontend chỉ nhập tham số và hiển thị kết quả.
 */
export function AllocatePage() {
  const { companies, companyId, setCompanyId } = useCompanySelection();
  const [partyType, setPartyType] = useState("Customer");
  const [party, setParty] = useState("");
  const [amount, setAmount] = useState("");
  const [postingDate, setPostingDate] = useState(
    () => new Date().toISOString().slice(0, 10));
  const [accountCode, setAccountCode] = useState("1120");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [createdName, setCreatedName] = useState("");

  const previewMutation = useMutation({
    mutationFn: async () => (await apiFetch<Preview>("/api/payments/allocate-preview", {
      method: "POST",
      body: JSON.stringify({ companyId, partyType, party, amount }),
    })).data,
    onSuccess: (data) => { setPreview(data); setCreatedName(""); },
  });
  const createMutation = useMutation({
    mutationFn: async () => {
      const company = companies.find((c) => c.id === companyId);
      const isReceive = partyType === "Customer";
      const created = (await apiFetch<DocRecord>("/api/Payment%20Entry", {
        method: "POST",
        body: JSON.stringify({
          data: {
            payment_type: isReceive ? "Receive" : "Pay",
            company: company?.name ?? "", posting_date: postingDate,
            party_type: partyType, party,
            ...(isReceive ? { paid_to: accountCode } : { paid_from: accountCode }),
            paid_amount: amount, currency: "VND",
          },
          children: {
            references: (preview?.allocations ?? []).map((a) => ({
              reference_doctype: a.voucherType, reference_name: a.voucherId,
              allocated_amount: a.allocated,
            })),
          },
        }),
      })).data;
      const submitted = (await apiFetch<DocRecord>(
        `/api/Payment%20Entry/${created.id}/submit`,
        { method: "POST", body: "{}" })).data;
      return submitted.name;
    },
    onSuccess: (name) => setCreatedName(name),
  });
  const error = previewMutation.error ?? createMutation.error;
  const invoiceById = new Map((preview?.invoices ?? []).map((i) => [i.voucherId, i]));
  const num = "px-2 py-1.5 text-right font-mono text-[12px]";

  return (
    <>
      <PageHeader title="Phân bổ thanh toán"
        description="Thu/chi tiền và phân bổ tự động theo ngày đến hạn — máy chủ tính phân bổ"
        actions={<CompanySelect companies={companies} companyId={companyId}
          onChange={setCompanyId} />} />
      <div className="space-y-4 px-4 py-4">
        <div className="grid max-w-4xl grid-cols-1 gap-3 md:grid-cols-3">
          <div className="space-y-1">
            <Label htmlFor="party-type">Loại đối tác</Label>
            <Select ariaLabel="Loại đối tác" value={partyType}
              onValueChange={(v) => { setPartyType(v); setPreview(null); }}
              options={[
                { value: "Customer", label: "Khách hàng (thu tiền)" },
                { value: "Supplier", label: "Nhà cung cấp (chi tiền)" },
              ]} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="party">Đối tác</Label>
            <Input id="party" aria-label="Đối tác" value={party}
              placeholder="Tên khách hàng / nhà cung cấp"
              onChange={(e) => setParty(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="amount">Số tiền thu/chi</Label>
            <Input id="amount" aria-label="Số tiền thu/chi" inputMode="decimal"
              value={amount} placeholder="250"
              onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="posting-date">Ngày thanh toán</Label>
            <Input id="posting-date" aria-label="Ngày thanh toán" type="date"
              value={postingDate} onChange={(e) => setPostingDate(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="account-code">Tài khoản tiền/ngân hàng (mã)</Label>
            <Input id="account-code" aria-label="Tài khoản tiền/ngân hàng (mã)"
              value={accountCode} onChange={(e) => setAccountCode(e.target.value)} />
          </div>
          <div className="flex items-end gap-2">
            <Button disabled={!companyId || !party || !amount || previewMutation.isPending}
              onClick={() => previewMutation.mutate()}>
              Xem phân bổ
            </Button>
            <Button variant="outline"
              disabled={!preview || createMutation.isPending || !!createdName}
              onClick={() => createMutation.mutate()}>
              Tạo phiếu và ghi sổ
            </Button>
          </div>
        </div>

        {createdName && (
          <p role="status" className="text-[13px] font-medium text-success">
            Đã ghi sổ phiếu thu/chi {createdName}
          </p>
        )}
        {previewMutation.isPending ? <DataSkeleton rows={4} />
          : error ? <ErrorState message={(error as ApiClientError).message}
              onRetry={() => previewMutation.mutate()} />
          : !preview ? (
            <EmptyState icon={Split}
              title="Nhập đối tác và số tiền, bấm Xem phân bổ để máy chủ chia tiền theo ngày đến hạn." />
          ) : preview.allocations.length === 0 ? (
            <EmptyState icon={Wallet}
              title={`Đối tác không còn hóa đơn nợ; toàn bộ ${formatMoney(preview.unallocated)} sẽ là tạm ứng.`} />
          ) : (
            <div className="space-y-2">
              <ReportTable label="Kết quả phân bổ">
                <thead>
                  <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                    <th className="px-2 py-1.5">Hóa đơn</th>
                    <th className="px-2 py-1.5">Ngày đến hạn</th>
                    <th className="px-2 py-1.5 text-right">Còn phải thu/trả</th>
                    <th className="px-2 py-1.5 text-right">Phân bổ</th>
                    <th className="px-2 py-1.5 text-right">Còn lại</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.allocations.map((line) => {
                    const inv = invoiceById.get(line.voucherId);
                    return (
                      <tr key={line.voucherId}
                        className="border-b border-border/60 hover:bg-surface-subtle">
                        <td className="px-2 py-1.5 font-mono text-[12px]">{line.voucherId}</td>
                        <td className="px-2 py-1.5 font-mono text-[12px]">{inv?.dueDate ?? ""}</td>
                        <td className={num}>{formatMoney(inv?.outstanding ?? "0")}</td>
                        <td className={num}>{formatMoney(line.allocated)}</td>
                        <td className={num}>{formatMoney(line.remainingOutstanding)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </ReportTable>
              <p className="text-[13px] text-muted-foreground" role="status">
                Đã phân bổ: {formatMoney(preview.totalAllocated)} ·{" "}
                Chưa phân bổ (tạm ứng): {preview.unallocated}
              </p>
            </div>
          )}
      </div>
    </>
  );
}
