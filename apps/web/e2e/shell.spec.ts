import { expect, test } from "@playwright/test";

test("AppShell: điều hướng và thu gọn sidebar", async ({ page }) => {
  await page.goto("/app");
  await expect(page.getByRole("heading", { name: "Trang chủ" })).toBeVisible();
  await page.getByRole("link", { name: "Công việc" }).click();
  await expect(page).toHaveURL(/\/app\/task/);
  await page.getByRole("button", { name: "Thu gọn thanh bên" }).click();
  await expect(page.locator("aside")).toHaveCSS("width", "56px");
});

test("reduced-motion tắt animation", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/app");
  const anim = await page.locator("main").evaluate((el) => getComputedStyle(el).animationName);
  expect(anim).toBe("none");
});
