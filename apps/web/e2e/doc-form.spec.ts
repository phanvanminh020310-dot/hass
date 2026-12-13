import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("DocForm từ metadata: tạo bản ghi, ghi sổ thì khóa trường", async ({ page }) => {
  await login(page);
  await page.getByRole("button", { name: "Tạo mới" }).first().click();
  await expect(page.getByRole("heading", { name: /Tạo Task/ })).toBeVisible();
  await page.getByLabel(/Tiêu đề/).fill("Việc kiểm chứng M2");
  await page.getByRole("button", { name: "Lưu", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/task\/[0-9a-f-]{36}/);
  await expect(page.getByText("Đã lưu chứng từ")).toBeVisible();
  await page.getByRole("button", { name: "Ghi sổ", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Ghi sổ" }).click();
  await expect(page.getByText("Đã ghi sổ").first()).toBeVisible();
  await expect(page.getByLabel(/Tiêu đề/)).toBeDisabled();
});
