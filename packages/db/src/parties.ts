import type { PoolClient } from "pg";

export interface CustomerRecord {
  id: string; name: string; taxId: string | null; customerGroup: string | null;
  creditLimit: string; defaultPriceList: string | null; paymentTerms: string | null;
  receivableAccount: string | null; disabled: boolean;
}
export async function createCustomer(client: PoolClient, tenantId: string, input: {
  name: string; taxId?: string; customerGroup?: string; territory?: string;
  creditLimit?: string; defaultPriceList?: string; paymentTerms?: string;
  defaultCurrency?: string; receivableAccount?: string;
}): Promise<CustomerRecord> {
  await client.query(
    `INSERT INTO customer (tenant_id, name, tax_id, customer_group, territory, credit_limit,
       default_price_list, payment_terms, default_currency, receivable_account)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (tenant_id, name) DO UPDATE SET tax_id=EXCLUDED.tax_id,
       customer_group=EXCLUDED.customer_group, territory=EXCLUDED.territory,
       credit_limit=EXCLUDED.credit_limit, default_price_list=EXCLUDED.default_price_list,
       payment_terms=EXCLUDED.payment_terms, default_currency=EXCLUDED.default_currency,
       receivable_account=EXCLUDED.receivable_account`,
    [tenantId, input.name, input.taxId ?? null, input.customerGroup ?? null,
     input.territory ?? null, input.creditLimit ?? "0", input.defaultPriceList ?? null,
     input.paymentTerms ?? null, input.defaultCurrency ?? null,
     input.receivableAccount ?? null]);
  return (await getCustomer(client, tenantId, input.name)) as CustomerRecord;
}
interface CustomerDb {
  id: string; name: string; tax_id: string | null; customer_group: string | null;
  credit_limit: string; default_price_list: string | null; payment_terms: string | null;
  receivable_account: string | null; disabled: boolean;
}
const toCustomer = (x: CustomerDb): CustomerRecord => ({
  id: x.id, name: x.name, taxId: x.tax_id, customerGroup: x.customer_group,
  creditLimit: x.credit_limit, defaultPriceList: x.default_price_list,
  paymentTerms: x.payment_terms, receivableAccount: x.receivable_account,
  disabled: x.disabled,
});
export async function getCustomer(
  client: PoolClient, tenantId: string, name: string,
): Promise<CustomerRecord | null> {
  const r = await client.query<CustomerDb>(
    "SELECT id, name, tax_id, customer_group, credit_limit::text, default_price_list, payment_terms, receivable_account, disabled FROM customer WHERE tenant_id=$1 AND name=$2",
    [tenantId, name]);
  return r.rows[0] ? toCustomer(r.rows[0]) : null;
}
export async function listCustomers(client: PoolClient, tenantId: string): Promise<CustomerRecord[]> {
  const r = await client.query<CustomerDb>(
    "SELECT id, name, tax_id, customer_group, credit_limit::text, default_price_list, payment_terms, receivable_account, disabled FROM customer WHERE tenant_id=$1 ORDER BY name",
    [tenantId]);
  return r.rows.map(toCustomer);
}

export interface SupplierRecord {
  id: string; name: string; taxId: string | null; supplierGroup: string | null;
  defaultPriceList: string | null; paymentTerms: string | null;
  payableAccount: string | null; disabled: boolean;
}
export async function createSupplier(client: PoolClient, tenantId: string, input: {
  name: string; taxId?: string; supplierGroup?: string; defaultPriceList?: string;
  paymentTerms?: string; defaultCurrency?: string; payableAccount?: string;
}): Promise<SupplierRecord> {
  await client.query(
    `INSERT INTO supplier (tenant_id, name, tax_id, supplier_group, default_price_list,
       payment_terms, default_currency, payable_account)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (tenant_id, name) DO UPDATE SET tax_id=EXCLUDED.tax_id,
       supplier_group=EXCLUDED.supplier_group, default_price_list=EXCLUDED.default_price_list,
       payment_terms=EXCLUDED.payment_terms, default_currency=EXCLUDED.default_currency,
       payable_account=EXCLUDED.payable_account`,
    [tenantId, input.name, input.taxId ?? null, input.supplierGroup ?? null,
     input.defaultPriceList ?? null, input.paymentTerms ?? null,
     input.defaultCurrency ?? null, input.payableAccount ?? null]);
  return (await getSupplier(client, tenantId, input.name)) as SupplierRecord;
}
interface SupplierDb {
  id: string; name: string; tax_id: string | null; supplier_group: string | null;
  default_price_list: string | null; payment_terms: string | null;
  payable_account: string | null; disabled: boolean;
}
const toSupplier = (x: SupplierDb): SupplierRecord => ({
  id: x.id, name: x.name, taxId: x.tax_id, supplierGroup: x.supplier_group,
  defaultPriceList: x.default_price_list, paymentTerms: x.payment_terms,
  payableAccount: x.payable_account, disabled: x.disabled,
});
export async function getSupplier(
  client: PoolClient, tenantId: string, name: string,
): Promise<SupplierRecord | null> {
  const r = await client.query<SupplierDb>(
    "SELECT * FROM supplier WHERE tenant_id=$1 AND name=$2", [tenantId, name]);
  return r.rows[0] ? toSupplier(r.rows[0]) : null;
}
export async function listSuppliers(client: PoolClient, tenantId: string): Promise<SupplierRecord[]> {
  const r = await client.query<SupplierDb>(
    "SELECT * FROM supplier WHERE tenant_id=$1 ORDER BY name", [tenantId]);
  return r.rows.map(toSupplier);
}

export interface AddressRecord {
  id: string; partyType: string; partyName: string; title: string;
  addressLine: string | null; city: string | null; isPrimary: boolean;
}
export async function createAddress(client: PoolClient, tenantId: string, input: {
  partyType: string; partyName: string; title?: string; addressLine?: string;
  ward?: string; district?: string; city?: string; isPrimary?: boolean; isShipping?: boolean;
}): Promise<AddressRecord> {
  const r = await client.query<{ id: string }>(
    `INSERT INTO address (tenant_id, party_type, party_name, title, address_line,
       ward, district, city, is_primary, is_shipping)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [tenantId, input.partyType, input.partyName, input.title ?? "Địa chỉ",
     input.addressLine ?? null, input.ward ?? null, input.district ?? null,
     input.city ?? null, input.isPrimary ?? false, input.isShipping ?? false]);
  return { id: r.rows[0]?.id ?? "", partyType: input.partyType, partyName: input.partyName,
    title: input.title ?? "Địa chỉ", addressLine: input.addressLine ?? null,
    city: input.city ?? null, isPrimary: input.isPrimary ?? false };
}
export async function listAddresses(
  client: PoolClient, tenantId: string, partyType: string, partyName: string,
): Promise<AddressRecord[]> {
  const r = await client.query<{
    id: string; party_type: string; party_name: string; title: string;
    address_line: string | null; city: string | null; is_primary: boolean;
  }>(`SELECT id, party_type, party_name, title, address_line, city, is_primary FROM address
      WHERE tenant_id=$1 AND party_type=$2 AND party_name=$3 ORDER BY is_primary DESC, title`,
    [tenantId, partyType, partyName]);
  return r.rows.map((x) => ({ id: x.id, partyType: x.party_type, partyName: x.party_name,
    title: x.title, addressLine: x.address_line, city: x.city, isPrimary: x.is_primary }));
}

export interface ContactRecord {
  id: string; partyType: string; partyName: string; name: string;
  email: string | null; phone: string | null; isPrimary: boolean;
}
export async function createContact(client: PoolClient, tenantId: string, input: {
  partyType: string; partyName: string; name: string;
  email?: string; phone?: string; designation?: string; isPrimary?: boolean;
}): Promise<ContactRecord> {
  const r = await client.query<{ id: string }>(
    `INSERT INTO contact (tenant_id, party_type, party_name, name, email, phone, designation, is_primary)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [tenantId, input.partyType, input.partyName, input.name, input.email ?? null,
     input.phone ?? null, input.designation ?? null, input.isPrimary ?? false]);
  return { id: r.rows[0]?.id ?? "", partyType: input.partyType, partyName: input.partyName,
    name: input.name, email: input.email ?? null, phone: input.phone ?? null,
    isPrimary: input.isPrimary ?? false };
}
export async function listContacts(
  client: PoolClient, tenantId: string, partyType: string, partyName: string,
): Promise<ContactRecord[]> {
  const r = await client.query<{
    id: string; party_type: string; party_name: string; name: string;
    email: string | null; phone: string | null; is_primary: boolean;
  }>(`SELECT id, party_type, party_name, name, email, phone, is_primary FROM contact
      WHERE tenant_id=$1 AND party_type=$2 AND party_name=$3 ORDER BY is_primary DESC, name`,
    [tenantId, partyType, partyName]);
  return r.rows.map((x) => ({ id: x.id, partyType: x.party_type, partyName: x.party_name,
    name: x.name, email: x.email, phone: x.phone, isPrimary: x.is_primary }));
}
