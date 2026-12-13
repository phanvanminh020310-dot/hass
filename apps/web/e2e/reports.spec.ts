import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("M9: dashboard, báo cáo tài chính, builder, import khô, PDF in", async ({ page }) => {
  await login(page, "ketoan@mau.local");

  // Dashboard KPI theo vai trò kế toán
  await page.goto("/app");
  await expect(page.getByText("Doanh thu năm nay")).toBeVisible();
  await expect(page.getByText("Phải thu khách hàng")).toBeVisible();
  await page.screenshot({ path: "../../docs/screens/09-dashboard.png", fullPage: true });

  // Báo cáo tài chính: tab P&L/BS/CF
  await page.goto("/app/accounting/financial-reports");
  await expect(page.getByRole("button", { name: "Kết quả kinh doanh" })).toBeVisible();
  await page.getByRole("button", { name: "Bảng cân đối kế toán" }).click();
  await expect(page.getByText(/Bảng cân đối:|Chưa có phát sinh/)).toBeVisible();
  await page.getByRole("button", { name: "Lưu chuyển tiền tệ" }).click();
  await expect(page.getByText(/Đối soát biến động tiền:|Chưa có phát sinh/)).toBeVisible();

  // Report builder trên Task seed + lưu view server
  await page.goto("/app/reports");
  await page.getByLabel("Loại chứng từ").click();
  await page.getByRole("option", { name: "Task", exact: true }).click();
  await page.getByLabel("Cột hiển thị").fill("name, title, status");
  await page.getByRole("button", { name: "Chạy báo cáo" }).click();
  await expect(page.getByText("Rà soát công nợ cuối tháng")).toBeVisible();
  await page.getByLabel("Tên view").fill("Công việc M9");
  await page.getByRole("button", { name: "Lưu view" }).click();
  await expect(page.getByRole("button", { name: "Công việc M9" })).toBeVisible();

  // Import CSV kiểm tra khô báo lỗi từng dòng
  await page.goto("/app/import");
  await page.getByLabel("Loại chứng từ").click();
  await page.getByRole("option", { name: "Task", exact: true }).click();
  await page.getByLabel("File CSV hoặc XLSX").setInputFiles({
    name: "task.csv", mimeType: "text/csv",
    buffer: Buffer.from("title,status\nViệc import M9,Mở\n,Thiếu tiêu đề\n"),
  });
  await page.getByRole("button", { name: "Kiểm tra khô" }).click();
  await expect(page.getByText(/Tổng 2 dòng · hợp lệ 1/)).toBeVisible();

  // PDF in chứng từ từ API Playwright: đúng định dạng PDF
  const pdf = await page.evaluate(async () => {
    const token = localStorage.getItem("hass:token") ?? "";
    const base = ((await (await fetch("/api/config")).json()) as { apiUrl: string }).apiUrl;
    const list = (await (await fetch(`${base}/api/Task`, {
      headers: { authorization: `Bearer ${token}` },
    })).json()) as { data: { rows: { name: string }[] } };
    const name = list.data.rows[0]?.name ?? "";
    const res = await fetch(`${base}/api/print/Task/${encodeURIComponent(name)}/pdf`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const bytes = new Uint8Array(await res.arrayBuffer());
    return {
      status: res.status,
      header: String.fromCharCode(...bytes.subarray(0, 4)),
      size: bytes.length,
    };
  });
  expect(pdf.status).toBe(200);
  expect(pdf.header).toBe("%PDF");
  expect(pdf.size).toBeGreaterThan(1000);
});
