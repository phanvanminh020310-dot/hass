import { Decimal, type TaxItemInput } from "@hass/core";
import type { PoolClient } from "pg";
import type { ChildRow } from "./child.js";
import { getItem, getItemPrice } from "./items.js";
import type { DocumentRecord } from "./lifecycle.js";
import { getCustomer } from "./parties.js";
import { evaluatePricingForTenant } from "./pricing.js";

const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
function decStr(v: unknown): string {
  if (v === undefined || v === null || v === "") return "0";
  return new Decimal(String(v)).toString();
}

/** Dòng hàng hóa đơn: rate trống → Item Price + Pricing Rule (M4-X3). */
export async function resolveInvoiceItems(
  client: PoolClient, tenantId: string, doc: DocumentRecord, itemRows: ChildRow[],
): Promise<TaxItemInput[]> {
// M4-X3: dòng chưa có đơn giá → Item Price theo bảng giá, rồi Pricing Rule.
const items: TaxItemInput[] = [];
for (const row of itemRows) {
  let rate = decStr(row.data["rate"]);
  const itemCode = str(row.data["item_code"]);
  if (new Decimal(rate).isZero() && itemCode) {
    let priceList = str(doc.data["price_list"]);
    const customerName = str(doc.data["customer"]);
    if (!priceList && customerName) {
      priceList = (await getCustomer(client, tenantId, customerName))?.defaultPriceList ?? undefined;
    }
    if (priceList) {
      const base = await getItemPrice(client, tenantId, itemCode, priceList,
        String(doc.data["posting_date"] ?? ""));
      if (base) {
        const item = await getItem(client, tenantId, itemCode);
        const priced = await evaluatePricingForTenant(client, tenantId, {
          itemCode, qty: decStr(row.data["qty"]),
          date: String(doc.data["posting_date"] ?? ""), baseRate: base, priceList,
          ...(item?.itemGroup ? { itemGroup: item.itemGroup } : {}),
          ...(customerName ? { customer: customerName } : {}),
        });
        rate = priced.rate;
      }
    }
  }
  items.push({
    qty: decStr(row.data["qty"]), rate,
    ...(str(row.data["discount_percent"]) ? { discountPercent: decStr(row.data["discount_percent"]) } : {}),
  });
}
  return items;
}
