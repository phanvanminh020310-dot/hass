-- M4-T04: Customer, Supplier, Address, Contact
CREATE TABLE customer (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  name text NOT NULL, tax_id text, customer_group text, territory text,
  credit_limit numeric(18,4) NOT NULL DEFAULT 0 CHECK (credit_limit >= 0),
  default_price_list text, payment_terms text, default_currency text,
  receivable_account text, disabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);
CREATE TABLE supplier (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  name text NOT NULL, tax_id text, supplier_group text,
  default_price_list text, payment_terms text, default_currency text,
  payable_account text, disabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);
CREATE TABLE address (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  party_type text NOT NULL CHECK (party_type IN ('Customer','Supplier','Company')),
  party_name text NOT NULL, title text NOT NULL DEFAULT 'Địa chỉ',
  address_line text, ward text, district text, city text, country text DEFAULT 'Việt Nam',
  is_primary boolean NOT NULL DEFAULT false, is_shipping boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX address_party_idx ON address (tenant_id, party_type, party_name);
CREATE TABLE contact (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  party_type text NOT NULL CHECK (party_type IN ('Customer','Supplier','Company')),
  party_name text NOT NULL, name text NOT NULL,
  email text, phone text, designation text,
  is_primary boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX contact_party_idx ON contact (tenant_id, party_type, party_name);
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['customer','supplier','address','contact'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO hass_app', t);
  END LOOP;
END $$;
