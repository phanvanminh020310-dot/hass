import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("M3: tạo bút toán, ghi sổ, xem sổ cái, hủy, cân đối phát sinh cân", async ({ page }) => {
  await login(page, "ketoan@mau.local");

  // Sơ đồ tài khoản đã seed
  await page.goto("/app/accounting/coa");
  await expect(page.getByText("Tiền mặt")).toBeVisible();
  await expect(page.getByText("Chênh lệch làm tròn")).toBeVisible();

  // Tạo bút toán: Nợ 1110 / Có 5110 = 1.500.000
  await page.goto("/app/journal-entry/new");
  await page.getByLabel("Công ty", { exact: true }).click();
  await page.getByRole("button", { name: /Công ty Thương mại Mẫu/ }).click();
  await page.getByLabel(/Ngày ghi sổ/).fill("2026-03-15");
  await page.getByRole("button", { name: "Thêm dòng" }).click();
  await page.getByLabel("Tài khoản (mã) dòng 1").fill("1110");
  await page.getByRole("button", { name: /1110 - Tiền mặt/ }).first().click();
  await page.getByLabel("Nợ dòng 1", { exact: true }).fill("1500000");
  await page.getByRole("button", { name: "Thêm dòng" }).click();
  await page.getByLabel("Tài khoản (mã) dòng 2").fill("5110");
  await page.getByRole("button", { name: /5110 - Doanh thu bán hàng/ }).first().click();
  await page.getByLabel("Có dòng 2", { exact: true }).fill("1500000");
  await page.getByRole("button", { name: "Lưu", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/journal-entry\/[0-9a-f-]{36}/);
  await expect(page.getByText(/JE-2026-/).first()).toBeVisible();

  // Ghi sổ (có xác nhận)
  await page.getByRole("button", { name: "Ghi sổ", exact: true }).first().click();
  await page.getByRole("button", { name: "Ghi sổ", exact: true }).last().click();
  await expect(page.getByRole("button", { name: "Hủy chứng từ" })).toBeVisible();

  // Sổ cái thấy hai dòng
  await page.goto("/app/accounting/general-ledger");
  await page.getByLabel("Công ty", { exact: true }).click();
  await page.getByRole("option", { name: /Công ty Thương mại Mẫu/ }).click();
  await expect(page.getByText("Tiền mặt").first()).toBeVisible();
  await expect(page.getByText("1.500.000").first()).toBeVisible();

  // Cân đối phát sinh khớp sổ cái
  await page.goto("/app/accounting/trial-balance");
  await expect(page.getByText("Đối chiếu sổ cái: khớp")).toBeVisible();
  await expect(page.getByText("Tổng cộng")).toBeVisible();

  // Hủy bút toán -> bút toán đảo, TB vẫn cân
  await page.goto("/app/journal-entry");
  await page.getByText(/JE-2026-/).first().dblclick();
  await page.getByRole("button", { name: "Hủy chứng từ" }).first().click();
  await page.getByRole("button", { name: "Hủy chứng từ" }).last().click();
  await expect(page.getByRole("button", { name: "Sửa đổi" })).toBeVisible();
  await page.goto("/app/accounting/trial-balance");
  await expect(page.getByText("Đối chiếu sổ cái: khớp")).toBeVisible();
});
