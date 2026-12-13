import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("Space mở PeekPanel, Esc đóng, Enter mở trang đầy đủ", async ({ page }) => {
  await login(page);
  await expect(page.getByText("Rà soát công nợ cuối tháng")).toBeVisible();
  await page.getByRole("listbox", { name: "Danh sách bản ghi" }).focus();
  await page.keyboard.press(" ");
  await expect(page.getByRole("complementary", { name: /Xem nhanh/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("complementary", { name: /Xem nhanh/ })).toHaveCount(0);
  await page.getByRole("listbox", { name: "Danh sách bản ghi" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/app\/task\/.+/);
});
