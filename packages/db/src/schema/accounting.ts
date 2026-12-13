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
import { boolean, customType } from "drizzle-orm/pg-core";
const ltree = customType<{ data: string }>({ dataType: () => "ltree" });
export const account = pgTable("account", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenant.id),
  companyId: uuid("company_id").notNull().references(() => company.id),
  accountNumber: text("account_number").notNull(), name: text("name").notNull(),
  parentId: uuid("parent_id"), path: ltree("path").notNull(),
  rootType: text("root_type").notNull(), accountType: text("account_type"),
  isGroup: boolean("is_group").notNull().default(false),
  currency: text("currency"), disabled: boolean("disabled").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
import { date as pgDate, jsonb } from "drizzle-orm/pg-core";
export const glEntry = pgTable("gl_entry", {
  id: uuid("id").notNull().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(), companyId: uuid("company_id").notNull(),
  postingDate: pgDate("posting_date").notNull(), accountId: uuid("account_id").notNull(),
  partyType: text("party_type"), partyId: text("party_id"), costCenterId: uuid("cost_center_id"),
  debit: numeric("debit", { precision: 18, scale: 4 }).notNull().default("0"),
  credit: numeric("credit", { precision: 18, scale: 4 }).notNull().default("0"),
  debitInAccountCurrency: numeric("debit_in_account_currency", { precision: 18, scale: 4 }).notNull().default("0"),
  creditInAccountCurrency: numeric("credit_in_account_currency", { precision: 18, scale: 4 }).notNull().default("0"),
  accountCurrency: text("account_currency"),
  voucherType: text("voucher_type").notNull(), voucherId: text("voucher_id").notNull(),
  voucherLineId: text("voucher_line_id"), against: text("against"), remarks: text("remarks"),
  isCancelled: boolean("is_cancelled").notNull().default(false),
  isOpening: boolean("is_opening").notNull().default(false),
  financeBook: text("finance_book"), dimensions: jsonb("dimensions").notNull().default({}),
  reversesEntryId: uuid("reverses_entry_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
