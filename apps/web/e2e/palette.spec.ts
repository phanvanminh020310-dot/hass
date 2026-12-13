import { expect, test } from "@playwright/test";

test("⌘K mở bảng lệnh, tìm tạo, G+A điều hướng, ? mở phím tắt", async ({ page }) => {
  await page.goto("/app");
  await page.keyboard.press("Control+k");
  await expect(page.getByPlaceholder(/Tìm trang/)).toBeVisible();
  await page.keyboard.type("tạo");
  await expect(page.getByRole("option", { name: /Tạo Công việc/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("g");
  await page.keyboard.press("a");
  await expect(page).toHaveURL(/\/app\/asset/);
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Phím tắt" })).toBeVisible();
});
