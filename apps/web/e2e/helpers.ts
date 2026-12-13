import { expect, type Page } from "@playwright/test";

export async function login(page: Page, email = "admin@mau.local"): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Mật khẩu").fill("hass-dev");
  await page.getByRole("button", { name: "Đăng nhập" }).click();
  await expect(page).toHaveURL(/\/app\/task/);
}
