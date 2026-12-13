import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("ChildGrid: dán 200 dòng từ Excel, tổng cột từ server", async ({ page }) => {
  await login(page);
  await page.getByRole("button", { name: "Tạo mới" }).first().click();
  await page.getByLabel(/Tiêu đề/).fill("Việc lưới con M2");
  await page.getByRole("button", { name: "Lưu", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/task\/[0-9a-f-]{36}/);

  await page.getByRole("button", { name: "Thêm dòng" }).click();
  await page.getByLabel("Mô tả dòng 1").focus();
  const lines = Array.from({ length: 200 }, (_, i) => `Hạng mục ${i + 1}\t2\t1000\t`).join("\n");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.evaluate((text) => navigator.clipboard.writeText(text), lines);
  await page.keyboard.press("Control+v");
  await expect(page.getByLabel("Mô tả dòng 2", { exact: true })).toHaveValue("Hạng mục 1");
  await page.getByRole("button", { name: "Lưu", exact: true }).click();
  await expect(page.getByText("Đã lưu chứng từ")).toBeVisible();
  await page.reload();
  // Tổng server: 200 dòng × 2 × 1000 = 400000; qty tổng 400.
  await expect(page.getByText("400000")).toBeVisible();
  await expect(page.getByLabel("Mô tả dòng 2", { exact: true })).toHaveValue("Hạng mục 1");
});
