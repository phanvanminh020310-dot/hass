import { expect, test, type Page } from "@playwright/test";
import { login } from "./helpers";

async function createInvoice(page: Page, dueDate: string, rate: string): Promise<void> {
  await page.goto("/app/sales-invoice/new");
  await page.getByLabel("Công ty", { exact: true }).click();
  await page.getByRole("button", { name: /Công ty Thương mại Mẫu/ }).click();
  await page.getByLabel("Khách hàng", { exact: true }).click();
  await page.getByRole("button", { name: /Công ty E2E Thanh Toán/ }).click();
  await page.getByLabel(/Ngày hóa đơn/).fill("2026-03-01");
  await page.getByLabel(/Ngày đến hạn/).fill(dueDate);
  await page.getByRole("button", { name: "Thêm dòng" }).first().click();
  await page.getByLabel("Mã hàng dòng 1").fill("SP-001");
  await page.getByRole("button", { name: /SP-001 - Nước suối/ }).first().click();
  await page.getByLabel("Số lượng dòng 1", { exact: true }).fill("1");
  await page.getByLabel("Đơn giá dòng 1", { exact: true }).fill(rate);
  await page.getByRole("button", { name: "Lưu", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/sales-invoice\/[0-9a-f-]{36}/);
  await page.getByRole("button", { name: "Ghi sổ", exact: true }).first().click();
  await page.getByRole("button", { name: "Ghi sổ", exact: true }).last().click();
  await expect(page.getByRole("button", { name: "Hủy chứng từ" })).toBeVisible();
}

test("M5: thu 250 phân bổ cho 2 hóa đơn 100/200 như T-PAY-1, xem tuổi nợ", async ({ page }) => {
  await login(page, "ketoan@mau.local");
  await createInvoice(page, "2026-03-05", "100");
  await createInvoice(page, "2026-03-10", "200");

  await page.goto("/app/payments/allocate");
  await expect(page.getByRole("heading", { name: "Phân bổ thanh toán" })).toBeVisible();
  await page.getByLabel("Công ty", { exact: true }).click();
  await page.getByRole("option", { name: /Công ty Thương mại Mẫu/ }).click();
  await page.getByLabel("Đối tác", { exact: true }).click();
  await page.getByRole("button", { name: /Công ty E2E Thanh Toán/ }).click();
  await page.getByLabel("Số tiền thu/chi", { exact: true }).fill("250");
  await page.getByLabel("Ngày thanh toán", { exact: true }).fill("2026-03-15");
  await page.getByRole("button", { name: "Xem phân bổ" }).click();

  // Server phân bổ: hóa đơn due 05/03 nhận 100 (hết nợ), due 10/03 nhận 150 (còn 50)
  await expect(page.getByText("2026-03-05")).toBeVisible();
  await expect(page.getByText("2026-03-10")).toBeVisible();
  await expect(page.getByText("Chưa phân bổ (tạm ứng): 0")).toBeVisible();
  const rows = page.getByRole("row");
  await expect(rows.filter({ hasText: "2026-03-05" })).toContainText("100");
  await expect(rows.filter({ hasText: "2026-03-10" })).toContainText("150");
  await expect(rows.filter({ hasText: "2026-03-10" })).toContainText("50");

  await page.getByRole("button", { name: "Tạo phiếu và ghi sổ" }).click();
  await expect(page.getByText(/Đã ghi sổ phiếu thu\/chi PAY-/)).toBeVisible();

  // Danh sách phiếu thu/chi thấy chứng từ
  await page.goto("/app/payment-entry");
  await expect(page.getByText(/PAY-2026-/).first()).toBeVisible();

  // Tuổi nợ: còn 50 ở bucket 0-30
  await page.goto("/app/payments/aging");
  await page.getByLabel("Công ty", { exact: true }).click();
  await page.getByRole("option", { name: /Công ty Thương mại Mẫu/ }).click();
  await page.getByLabel("Tính đến ngày", { exact: true }).fill("2026-03-15");
  const agingRow = page.getByRole("row").filter({ hasText: "Công ty E2E Thanh Toán" });
  await expect(agingRow).toBeVisible();
  await expect(agingRow).toContainText("50");
  await page.screenshot({ path: "../../docs/screens/05-thanh-toan.png", fullPage: true });
});
