import type { DocTypeDef } from "@hass/meta";
export interface DocRecord {
  id: string; name: string; doctype: string; docstatus: number; version: number;
  ownerId: string; amendedFrom: string | null;
  data: Record<string, unknown>; custom: Record<string, unknown>;
  permissions: Record<string, boolean>;
  children?: Record<string, { id: string; idx: number; data: Record<string, unknown> }[]>;
  childrenTotals?: Record<string, Record<string, string>>;
}
export interface MetaResponse {
  def: DocTypeDef;
  columns: { fieldname: string; label: string; fieldtype: string }[];
  filters: { fieldname: string; label: string; fieldtype: string; options?: string[] }[];
  layout: { fields: unknown[]; tables: unknown[] };
  childDefs: DocTypeDef[];
}
export const SLUG_TO_DOCTYPE: Record<string, string> = {
  task: "Task", customer: "Customer", item: "Item", asset: "Asset",
  "journal-entry": "Journal Entry",
  "sales-invoice": "Sales Invoice",
  "purchase-invoice": "Purchase Invoice",
  "payment-entry": "Payment Entry",
  "payment-request": "Payment Request",
  "stock-entry": "Stock Entry",
  "purchase-receipt": "Purchase Receipt",
  "delivery-note": "Delivery Note",
  "stock-reconciliation": "Stock Reconciliation",
  "material-request": "Material Request",
  "landed-cost-voucher": "Landed Cost Voucher",
  "quality-inspection": "Quality Inspection",
  quotation: "Quotation",
  "sales-order": "Sales Order",
  "request-for-quotation": "Request for Quotation",
  "supplier-quotation": "Supplier Quotation",
  "purchase-order": "Purchase Order",
  "pos-profile": "POS Profile",
  "pos-invoice": "POS Invoice",
  "pos-closing-entry": "POS Closing Entry",
  lead: "Lead",
  opportunity: "Opportunity",
  "asset-category": "Asset Category",
  "asset-movement": "Asset Movement",
  "asset-maintenance": "Asset Maintenance",
  "asset-repair": "Asset Repair",
  "asset-value-adjustment": "Asset Value Adjustment",
  "asset-disposal": "Asset Disposal",
  "asset-stocktake": "Asset Stocktake",
  "asset-handover": "Asset Handover",
};
export function slugForDoctype(doctype: string): string {
  const entry = Object.entries(SLUG_TO_DOCTYPE).find(([, v]) => v === doctype);
  return entry ? entry[0] : doctype.toLowerCase().replaceAll(" ", "-");
}
