import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("Timeline: bình luận, đính kèm, audit diff", async ({ page }) => {
  await login(page);
  await page.getByText("Rà soát công nợ cuối tháng").dblclick();
  await expect(page.getByRole("heading", { name: "Dòng thời gian" })).toBeVisible();
  await expect(page.getByText("Tạo mới").first()).toBeVisible();
  await page.getByLabel("Bình luận").fill("Đã kiểm tra số liệu M2");
  await page.getByRole("button", { name: "Gửi" }).click();
  await expect(page.getByText("Đã kiểm tra số liệu M2")).toBeVisible();
  await page.getByLabel("Đính kèm tệp").setInputFiles({
    name: "bien-ban.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("noi dung bien ban"),
  });
  await expect(page.getByText("bien-ban.txt")).toBeVisible();
});
