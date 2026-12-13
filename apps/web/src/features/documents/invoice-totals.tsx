"use client";
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "../../lib/api";

interface Calculation {
  netTotal: string; totalTaxes: string; grandTotal: string;
  taxes: { amount: string; description?: string; rate: string }[];
}
const fmt = (v: string) =>
  Number(v).toLocaleString("vi-VN", { maximumFractionDigits: 2 });

/** Tổng hóa đơn tính ở server (P1): frontend chỉ hiển thị chuỗi server trả. */
export function InvoiceTotalsPanel({ values, children }: {
  values: Record<string, unknown>;
  children: Record<string, Record<string, unknown>[]>;
}) {
  const items = (children["items"] ?? []).map((r) => ({
    qty: String(r["qty"] ?? "0"), rate: String(r["rate"] ?? "0"),
    ...(r["discount_percent"] ? { discountPercent: String(r["discount_percent"]) } : {}),
  })).filter((i) => i.qty !== "0" && i.rate !== "0");
  const taxes = (children["taxes"] ?? []).map((r) => ({
    chargeType: String(r["charge_type"] || "ON_NET_TOTAL"),
    rate: String(r["rate"] ?? "0"),
    amount: String(r["tax_amount"] ?? "0"),
    ...(typeof r["row_id"] === "number" ? { rowId: r["row_id"] } : {}),
    ...(r["account_head"] ? { accountHead: String(r["account_head"]) } : {}),
    ...(r["description"] ? { description: String(r["description"]) } : {}),
    includedInPrintRate: r["included_in_print_rate"] === true,
    addDeduct: r["add_deduct"] === "Deduct" ? "Deduct" : "Add",
  }));
  const discountAmount = values["discount_amount"]
    ? String(values["discount_amount"]) : undefined;
  const calc = useQuery({
    queryKey: ["invoice-calc", JSON.stringify({ items, taxes, discountAmount })],
    enabled: items.length > 0,
    queryFn: async () => (await apiFetch<Calculation>("/api/invoices/calculate", {
      method: "POST",
      body: JSON.stringify({ items, taxes, ...(discountAmount ? { discountAmount } : {}) }),
    })).data,
  });
  return (
    <section aria-label="Tổng hóa đơn" className="rounded-lg border border-border p-3">
      <h2 className="pb-2 text-[13px] font-semibold">Tổng hóa đơn (server tính)</h2>
      {items.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">Thêm dòng hàng để xem tổng.</p>
      ) : calc.isLoading ? (
        <p className="text-[13px] text-muted-foreground">Đang tính…</p>
      ) : calc.isError ? (
        <p className="text-[13px] text-danger">Không tính được tổng, kiểm tra dòng hàng/thuế.</p>
      ) : calc.data ? (
        <dl className="space-y-2 text-[13px]">
          <div className="flex justify-between">
            <dt className="text-muted-foreground">Tiền chưa thuế</dt>
            <dd className="font-mono">{fmt(calc.data.netTotal)}</dd>
          </div>
          {calc.data.taxes.map((tax, i) => (
            <div key={i} className="flex justify-between">
              <dt className="text-muted-foreground">
                {tax.description ?? `Thuế ${tax.rate}%`}
              </dt>
              <dd className="font-mono">{fmt(tax.amount)}</dd>
            </div>
          ))}
          <div className="flex justify-between border-t border-border pt-2 font-semibold">
            <dt>Tổng thanh toán</dt>
            <dd className="font-mono">{fmt(calc.data.grandTotal)}</dd>
          </div>
        </dl>
      ) : null}
    </section>
  );
}
