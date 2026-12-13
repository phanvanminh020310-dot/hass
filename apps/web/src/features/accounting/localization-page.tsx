"use client";
import { Button, DataSkeleton, EmptyState, ErrorState, Input, PageHeader } from "@hass/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Landmark, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { apiFetch, ApiClientError } from "../../lib/api";
import { CompanySelect, useCompanySelection } from "./shared";

interface CoaTemplate {
  code: string; label: string; status: string; note: string; accountCount: number;
}
interface Setting {
  coaTemplateCode: string | null; locale: string; currency: string;
  dateFormat: string; einvoiceProvider: string | null;
  einvoiceConfig: Record<string, unknown>;
}
interface EInvoiceIssue {
  id: string; salesInvoiceName: string; provider: string; status: string;
  providerRef: string | null;
}

/** M10-X6: UI cấu hình localization VN [CẦN KẾ TOÁN XÁC NHẬN]. */
export function LocalizationPage() {
  const { companies, companyId, setCompanyId } = useCompanySelection();
  const queryClient = useQueryClient();
  const [provider, setProvider] = useState("");
  const templates = useQuery({
    queryKey: ["localization-templates"],
    queryFn: async () =>
      (await apiFetch<CoaTemplate[]>("/api/localization/coa-templates")).data,
  });
  const setting = useQuery({
    queryKey: ["localization-setting"],
    queryFn: async () =>
      (await apiFetch<Setting>("/api/localization/setting")).data,
  });
  const issues = useQuery({
    queryKey: ["localization-einvoice"],
    queryFn: async () =>
      (await apiFetch<EInvoiceIssue[]>("/api/localization/einvoice")).data,
  });
  useEffect(() => {
    if (setting.data) setProvider(setting.data.einvoiceProvider ?? "");
  }, [setting.data]);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["localization-setting"] });
    void queryClient.invalidateQueries({ queryKey: ["localization-einvoice"] });
  };
  const applyCoa = useMutation({
    mutationFn: async (code: string) => apiFetch<{ created: number }>(
      "/api/localization/apply-coa",
      { method: "POST", body: JSON.stringify({ companyId, code }) }),
    onSuccess: (res) => {
      toast.success(`Đã chọn mẫu COA (${res.data.created} tài khoản mới)`);
      invalidate();
    },
    onError: (e) => toast.error(
      e instanceof ApiClientError ? e.message : "Chọn mẫu COA thất bại"),
  });
  const saveProvider = useMutation({
    mutationFn: async () => apiFetch("/api/localization/setting", {
      method: "PUT",
      body: JSON.stringify({ einvoiceProvider: provider.trim() || null }),
    }),
    onSuccess: () => { toast.success("Đã lưu cấu hình nhà cung cấp hóa đơn điện tử"); invalidate(); },
    onError: (e) => toast.error(
      e instanceof ApiClientError ? e.message : "Lưu cấu hình thất bại"),
  });

  const loading = templates.isLoading || setting.isLoading;
  const error = templates.error ?? setting.error;
  return (
    <>
      <PageHeader title="Localization Việt Nam"
        description="Mẫu COA cấu hình và hook hóa đơn điện tử — cần kế toán xác nhận"
        actions={<CompanySelect companies={companies} companyId={companyId}
          onChange={setCompanyId} />} />
      <div className="space-y-6 px-4 py-4">
        <div className="flex gap-2 rounded-lg border border-border bg-surface-subtle p-3 text-[13px]">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" />
          <p>
            Mẫu COA TT133/TT99 là <strong>khung cấu hình chờ kế toán xác nhận</strong>,
            chưa khẳng định tuân thủ thông tư. Hóa đơn điện tử là hook tích hợp
            (hàng đợi phát hành), chưa gọi nhà cung cấp thật.
          </p>
        </div>
        {loading ? <DataSkeleton />
          : error ? <ErrorState message={(error as ApiClientError).message}
              onRetry={() => { void templates.refetch(); void setting.refetch(); }} />
          : (
            <>
              <section aria-label="Mẫu sơ đồ tài khoản" className="space-y-2">
                <h2 className="text-[15px] font-semibold">Mẫu sơ đồ tài khoản</h2>
                <p className="text-[13px] text-muted-foreground">
                  Đang chọn: {setting.data?.coaTemplateCode ?? "chưa chọn"} ·
                  Định dạng {setting.data?.locale} · {setting.data?.currency} ·
                  Ngày {setting.data?.dateFormat}
                </p>
                {(templates.data ?? []).length === 0
                  ? <EmptyState icon={Landmark} title="Chưa có mẫu COA nào." />
                  : (templates.data ?? []).map((tpl) => (
                    <div key={tpl.code}
                      className="flex items-center gap-3 rounded-lg border border-border p-3">
                      <div className="min-w-0">
                        <p className="font-medium">{tpl.label}</p>
                        <p className="text-[12px] text-muted-foreground">
                          {tpl.accountCount} tài khoản · {tpl.status}
                        </p>
                        <p className="text-[12px] text-muted-foreground">{tpl.note}</p>
                      </div>
                      <Button size="sm" className="ml-auto shrink-0"
                        disabled={!companyId || applyCoa.isPending}
                        onClick={() => applyCoa.mutate(tpl.code)}>
                        Chọn mẫu {tpl.code}
                      </Button>
                    </div>
                  ))}
              </section>
              <section aria-label="Hóa đơn điện tử" className="space-y-2">
                <h2 className="text-[15px] font-semibold">Hóa đơn điện tử (hook)</h2>
                <div className="flex max-w-xl gap-2">
                  <Input aria-label="Nhà cung cấp hóa đơn điện tử"
                    placeholder="Mã nhà cung cấp (để trống = chưa cấu hình)"
                    value={provider} onChange={(e) => setProvider(e.target.value)} />
                  <Button size="sm" disabled={saveProvider.isPending}
                    onClick={() => saveProvider.mutate()}>
                    Lưu cấu hình
                  </Button>
                </div>
                {issues.isLoading ? <DataSkeleton />
                  : issues.isError ? (
                    <ErrorState message={(issues.error as ApiClientError).message}
                      onRetry={() => void issues.refetch()} />)
                  : (issues.data ?? []).length === 0 ? (
                    <EmptyState icon={Landmark}
                      title="Chưa có yêu cầu phát hành hóa đơn điện tử nào." />)
                  : (
                    <ul className="divide-y divide-border/60">
                      {(issues.data ?? []).map((issue) => (
                        <li key={issue.id} className="flex h-9 items-center gap-3">
                          <span className="font-mono text-[12px]">{issue.salesInvoiceName}</span>
                          <span>{issue.provider}</span>
                          <span className="ml-auto text-[12px] text-muted-foreground">
                            {issue.status}{issue.providerRef ? ` · ${issue.providerRef}` : ""}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
              </section>
            </>
          )}
      </div>
    </>
  );
}
