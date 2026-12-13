import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("Link field autocomplete chọn Công ty thật", async ({ page }) => {
  await login(page);
  await page.getByRole("button", { name: "Tạo mới" }).first().click();
  await page.getByLabel("Công ty", { exact: true }).click();
  await page.getByRole("button", { name: "Công ty Thương mại Mẫu" }).click();
  await expect(page.getByLabel("Công ty", { exact: true })).toHaveValue("Công ty Thương mại Mẫu");
});

test("ActionBar ẩn theo permissions: Stock User không tạo/ghi sổ", async ({ page }) => {
  await login(page, "kho@mau.local");
  await expect(page.getByText("Rà soát công nợ cuối tháng")).toBeVisible();
  await expect(page.getByRole("button", { name: "Tạo mới" })).toHaveCount(0);
  await page.getByText("Rà soát công nợ cuối tháng").dblclick();
  await expect(page.getByRole("button", { name: "Ghi sổ", exact: true })).toHaveCount(0);
});
