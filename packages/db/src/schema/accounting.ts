import { date, numeric, pgTable, smallint, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { company, tenant } from "./core.js";

export const currency = pgTable("currency", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenant.id),
  code: text("code").notNull(), name: text("name").notNull(),
  symbol: text("symbol").notNull().default(""),
  precision: smallint("precision").notNull().default(2),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export const fiscalYear = pgTable("fiscal_year", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenant.id),
  companyId: uuid("company_id").notNull().references(() => company.id),
  name: text("name").notNull(),
  startDate: date("start_date").notNull(), endDate: date("end_date").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export const exchangeRate = pgTable("exchange_rate", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenant.id),
  fromCurrency: text("from_currency").notNull(), toCurrency: text("to_currency").notNull(),
  rateDate: date("rate_date").notNull(), rate: numeric("rate", { precision: 18, scale: 8 }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
