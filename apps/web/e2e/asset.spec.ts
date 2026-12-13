import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("M8: danh sách tài sản, chi tiết lịch khấu hao, ghi khấu hao đến hạn", async ({ page }) => {
  await login(page, "ketoan@mau.local");
  await page.goto("/app/asset");
  await expect(page.getByText("Máy đóng gói tự động").first()).toBeVisible();
  await page.getByText("Máy đóng gói tự động").first().dblclick();
  await expect(page.getByText("Khấu hao & giá trị còn lại")).toBeVisible();
  await expect(page.getByText("12.000.000").first()).toBeVisible();
  await expect(page.getByText("300.000").first()).toBeVisible();
  await page.screenshot({ path: "../../docs/screens/08-tai-san.png", fullPage: true });
  const run = page.getByRole("button", { name: "Ghi khấu hao đến hạn" });
  if (await run.isVisible()) {
    await run.click();
    await expect(page.getByText(/Đã ghi khấu hao/)).toBeVisible();
  }
  await page.goto("/app/asset-stocktake");
  await expect(page.getByText(/Kiểm kê|Asset Stocktake/).first()).toBeVisible();
});
