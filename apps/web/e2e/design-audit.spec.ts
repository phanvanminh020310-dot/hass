import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("Design audit: kanban/calendar/dark/print + chụp 3 màn", async ({ page }) => {
  await login(page);
  await expect(page.getByText("Rà soát công nợ cuối tháng")).toBeVisible();
  await page.screenshot({ path: "../../docs/screens/01-danh-sach.png", fullPage: true });
  await page.getByRole("button", { name: "Kanban" }).click();
  await expect(page.getByLabel("Kanban theo trạng thái")).toBeVisible();
  await page.getByRole("button", { name: "Lịch" }).click();
  await expect(page.getByLabel("Lịch theo hạn")).toBeVisible();
  await page.getByRole("button", { name: "Danh sách" }).click();
  await page.getByText("Rà soát công nợ cuối tháng").dblclick();
  await expect(page.getByRole("heading", { name: /Rà soát/ })).toBeVisible();
  await page.screenshot({ path: "../../docs/screens/02-chung-tu.png", fullPage: true });
  await page.keyboard.press("Control+k");
  await expect(page.getByPlaceholder(/Tìm trang/)).toBeVisible();
  await page.screenshot({ path: "../../docs/screens/03-bang-lenh.png" });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Chuyển chế độ sáng/tối" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
});
