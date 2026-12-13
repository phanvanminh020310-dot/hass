import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("M7: SO ghi sổ → Tạo hóa đơn bán từ SO → tiến độ bill 100% + liên kết", async ({ page }) => {
  await login(page, "banhang@mau.local");

  await page.goto("/app/sales-order/new");
  await page.getByLabel("Công ty", { exact: true }).click();
  await page.getByRole("button", { name: /Công ty Thương mại Mẫu/ }).click();
  await page.getByLabel("Khách hàng", { exact: true }).click();
  await page.getByRole("button", { name: /Công ty ABC/ }).click();
  await page.getByLabel(/Ngày chứng từ/).fill("2026-03-16");
  await page.getByLabel("Kho mặc định", { exact: true }).fill("KHO-CHINH");
  await page.getByRole("button", { name: /KHO-CHINH - Kho chính/ }).first().click();

  await page.getByRole("button", { name: "Thêm dòng" }).first().click();
  await page.getByLabel("Mã hàng dòng 1").fill("SP-001");
  await page.getByRole("button", { name: /SP-001 - Nước suối/ }).first().click();
  await page.getByLabel("Số lượng dòng 1", { exact: true }).fill("5");
  await page.getByLabel("Đơn giá dòng 1", { exact: true }).fill("5000");

  await page.getByRole("button", { name: "Lưu", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/sales-order\/[0-9a-f-]{36}/);
  await expect(page.getByText(/SO-2026-/).first()).toBeVisible();

  await page.getByRole("button", { name: "Ghi sổ", exact: true }).first().click();
  await page.getByRole("button", { name: "Ghi sổ", exact: true }).last().click();
  await expect(page.getByRole("button", { name: "Hủy chứng từ" })).toBeVisible();
  await expect(page.getByText("Chuỗi mua / bán")).toBeVisible();
  await expect(page.getByText("Chờ giao và xuất hóa đơn").first()).toBeVisible();

  // Tạo hóa đơn bán từ SO qua panel Tạo từ…
  await page.getByRole("button", { name: "Tạo Hóa đơn bán" }).click();
  await expect(page).toHaveURL(/\/app\/sales-invoice\/[0-9a-f-]{36}/);
  await expect(page.getByLabel("Số lượng dòng 1", { exact: true })).toHaveValue("5");
  await page.getByRole("button", { name: "Ghi sổ", exact: true }).first().click();
  await page.getByRole("button", { name: "Ghi sổ", exact: true }).last().click();
  await expect(page.getByRole("button", { name: "Hủy chứng từ" })).toBeVisible();
  await expect(page.getByLabel("Tổng thanh toán")).toHaveValue("25000");

  // Quay lại SO qua sơ đồ liên kết, tiến độ bill 100%.
  await page.getByRole("button", { name: /Sales Order SO-2026-/ }).click();
  await expect(page).toHaveURL(/\/app\/sales-order\/[0-9a-f-]{36}/);
  await expect(page.getByText("Đã xuất hóa đơn").first()).toBeVisible();
  await expect(page.getByText("100%").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Sales Invoice SINV-2026-/ }))
    .toBeVisible();
  await page.screenshot({ path: "../../docs/screens/07-ban-hang.png", fullPage: true });

  // Nav Bán hàng thấy đơn bán.
  await page.goto("/app/sales-order");
  await expect(page.getByText(/SO-2026-/).first()).toBeVisible();
});
