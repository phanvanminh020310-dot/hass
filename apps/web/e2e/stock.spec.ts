import { expect, test, type Page } from "@playwright/test";
import { login } from "./helpers";

async function stockEntry(page: Page, type: string, date: string,
  qty: string, rate: string | null, warehouseLabel: string): Promise<void> {
  await page.goto("/app/stock-entry/new");
  if (type !== "Material Receipt") {
    await page.getByLabel("Loại phiếu kho", { exact: true }).click();
    await page.getByRole("option", { name: type }).click();
  }
  await page.getByLabel("Công ty", { exact: true }).click();
  await page.getByRole("button", { name: /Công ty Thương mại Mẫu/ }).click();
  await page.getByLabel(/Ngày ghi sổ/).fill(date);
  await page.getByRole("button", { name: "Thêm dòng" }).first().click();
  await page.getByLabel("Mã hàng dòng 1").fill("SP-001");
  await page.getByRole("button", { name: /SP-001 - Nước suối/ }).first().click();
  await page.getByLabel("Số lượng dòng 1", { exact: true }).fill(qty);
  if (rate) {
    await page.getByLabel("Đơn giá nhập dòng 1", { exact: true }).fill(rate);
  }
  await page.getByLabel(`${warehouseLabel} dòng 1`).fill("KHO-CHINH");
  await page.getByRole("button", { name: /KHO-CHINH - Kho chính/ }).first().click();
  await page.getByRole("button", { name: "Lưu", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/stock-entry\/[0-9a-f-]{36}/);
  await page.getByRole("button", { name: "Ghi sổ", exact: true }).first().click();
  await page.getByRole("button", { name: "Ghi sổ", exact: true }).last().click();
  await expect(page.getByRole("button", { name: "Hủy chứng từ" })).toBeVisible();
}

test("M6: nhập 2 lô giá khác, xuất xem giá vốn, bin và báo cáo kho", async ({ page }) => {
  await login(page, "kho@mau.local");
  await stockEntry(page, "Material Receipt", "2026-03-01", "10", "100", "Kho nhập");
  await stockEntry(page, "Material Receipt", "2026-03-02", "10", "120", "Kho nhập");
  await stockEntry(page, "Material Issue", "2026-03-03", "5", null, "Kho xuất");
  // Giá vốn xuất 5 × 110 = 550 do server tính, hiện trên phiếu
  await expect(page.getByText("550").first()).toBeVisible();

  await page.goto("/app/stock/bins");
  await expect(page.getByRole("heading", { name: "Tồn kho theo kho" })).toBeVisible();
  await page.getByLabel("Công ty", { exact: true }).click();
  await page.getByRole("option", { name: /Công ty Thương mại Mẫu/ }).click();
  const binRow = page.getByRole("row").filter({ hasText: "SP-001" });
  await expect(binRow).toContainText("KHO-CHINH");
  await expect(binRow).toContainText("15");
  await expect(binRow).toContainText("1.650");
  await expect(binRow).toContainText("110");
  await page.screenshot({ path: "../../docs/screens/06-kho.png", fullPage: true });

  await page.goto("/app/stock/reports");
  await expect(page.getByRole("heading", { name: "Báo cáo kho" })).toBeVisible();
  await page.getByLabel("Công ty", { exact: true }).click();
  await page.getByRole("option", { name: /Công ty Thương mại Mẫu/ }).click();
  await expect(page.getByRole("row").filter({ hasText: "SP-001" }))
    .toContainText("1.650");
  await page.getByRole("button", { name: "Sổ kho" }).click();
  await expect(page.getByText("550").first()).toBeVisible();
});
