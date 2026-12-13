import { expect, test } from "@playwright/test";

test("trang chủ hiển thị Hass ERP và nút Bắt đầu", async ({ page }) => {
  await page.goto("/app");
  await expect(page.getByRole("heading", { name: "Trang chủ" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Đăng nhập" })).toBeVisible();
});
