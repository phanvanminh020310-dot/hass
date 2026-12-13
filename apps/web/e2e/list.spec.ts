import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("DataList: dữ liệu thật, lọc chip, nhóm, URL giữ trạng thái", async ({ page }) => {
  await login(page);
  await expect(page.getByText("Rà soát công nợ cuối tháng")).toBeVisible();
  await expect(page.getByRole("heading", { name: /Đang làm/ })).toBeVisible();
  await page.getByRole("button", { name: /Trạng thái: Mở/ }).click();
  await expect(page.getByText("Kiểm kê kho quý")).toBeVisible();
  await expect(page.getByText("Rà soát công nợ cuối tháng")).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("Kiểm kê kho quý")).toBeVisible();
  await expect(page.getByText("Rà soát công nợ cuối tháng")).toHaveCount(0);
});
