import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("M4: tạo hóa đơn bán nhiều dòng, xem thuế server, ghi sổ", async ({ page }) => {
  await login(page, "banhang@mau.local");

  await page.goto("/app/sales-invoice/new");
  await page.getByLabel("Công ty", { exact: true }).click();
  await page.getByRole("button", { name: /Công ty Thương mại Mẫu/ }).click();
  await page.getByLabel("Khách hàng", { exact: true }).click();
  await page.getByRole("button", { name: /Công ty ABC/ }).click();
  await page.getByLabel(/Ngày hóa đơn/).fill("2026-03-15");
  await page.getByLabel("Mẫu thuế", { exact: true }).fill("VAT 10%");

  // Dòng hàng 1: 2 × 100.000; dòng 2: 1 × 50.000 → net 250.000, VAT 25.000
  await page.getByRole("button", { name: "Thêm dòng" }).first().click();
  await page.getByLabel("Mã hàng dòng 1").fill("SP-001");
  await page.getByRole("button", { name: /SP-001 - Nước suối/ }).first().click();
  await page.getByLabel("Số lượng dòng 1", { exact: true }).fill("2");
  await page.getByLabel("Đơn giá dòng 1", { exact: true }).fill("100000");
  await page.getByRole("button", { name: "Thêm dòng" }).first().click();
  await page.getByLabel("Mã hàng dòng 2").fill("SP-002");
  await page.getByRole("button", { name: /SP-002 - Trà xanh/ }).first().click();
  await page.getByLabel("Số lượng dòng 2", { exact: true }).fill("1");
  await page.getByLabel("Đơn giá dòng 2", { exact: true }).fill("50000");

  // Dòng thuế VAT 10% nhập tay (template cũng tự điền khi ghi sổ nếu trống)
  await page.getByRole("button", { name: "Thêm dòng" }).last().click();
  await page.getByLabel("Thuế suất % dòng 1", { exact: true }).fill("10");
  await page.getByLabel("TK thuế dòng 1").fill("3330");
  await page.getByRole("button", { name: /3330 - Thuế/ }).first().click();

  // Tổng tính ở server: 250.000 + 25.000 = 275.000
  await expect(page.getByText("Tổng hóa đơn (server tính)")).toBeVisible();
  await expect(page.getByText("275.000").first()).toBeVisible();

  await page.getByRole("button", { name: "Lưu", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/sales-invoice\/[0-9a-f-]{36}/);
  await expect(page.getByText(/SINV-2026-/).first()).toBeVisible();

  await page.getByRole("button", { name: "Ghi sổ", exact: true }).first().click();
  await page.getByRole("button", { name: "Ghi sổ", exact: true }).last().click();
  await expect(page.getByRole("button", { name: "Hủy chứng từ" })).toBeVisible();
  await expect(page.getByLabel("Trạng thái thanh toán")).toHaveValue("Chưa thanh toán");
  await expect(page.getByLabel("Tổng thanh toán")).toHaveValue("275000");
  await expect(page.getByLabel("Còn phải thu/trả")).toHaveValue("275000");

  await page.screenshot({ path: "../../docs/screens/04-hoa-don-ban.png", fullPage: true });

  // Danh sách hóa đơn bán kiểu Linear thấy chứng từ
  await page.goto("/app/sales-invoice");
  await expect(page.getByText(/SINV-2026-/).first()).toBeVisible();
  await expect(page.getByText("Công ty ABC").first()).toBeVisible();
});
