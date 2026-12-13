import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("Đăng nhập, đổi công ty/chi nhánh, dữ liệu đổi theo", async ({ page }) => {
  await login(page);
  await expect(page.getByText("Doanh nghiệp mẫu").first()).toBeVisible();
  await expect(page.getByText("Đào tạo nhân viên mới")).toBeVisible();
  await page.getByLabel("Lọc theo công ty").click();
  await page.getByRole("option", { name: "Công ty Thương mại Mẫu" }).click();
  await expect(page.getByText("Rà soát công nợ cuối tháng")).toBeVisible();
  await expect(page.getByText("Đào tạo nhân viên mới")).toHaveCount(0);
  await page.getByLabel("Lọc theo chi nhánh").click();
  await page.getByRole("option", { name: "Chi nhánh Hà Nội" }).click();
  await expect(page.getByText("Rà soát công nợ cuối tháng")).toBeVisible();
  await expect(page.getByText("Kiểm kê kho quý")).toHaveCount(0);
});
