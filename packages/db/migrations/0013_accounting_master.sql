-- M3-T01: Currency, Fiscal Year, Exchange Rate, company.default_currency
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE company ADD COLUMN default_currency text;
CREATE TABLE currency (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  code text NOT NULL, name text NOT NULL, symbol text NOT NULL DEFAULT '',
  precision smallint NOT NULL DEFAULT 2 CHECK (precision BETWEEN 0 AND 6),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);
CREATE TABLE fiscal_year (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  company_id uuid NOT NULL REFERENCES company(id),
  name text NOT NULL, start_date date NOT NULL, end_date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date),
  UNIQUE (tenant_id, company_id, name),
  EXCLUDE USING gist (
    tenant_id WITH =, company_id WITH =,
    daterange(start_date, end_date, '[]') WITH &&
  )
);
CREATE TABLE exchange_rate (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  from_currency text NOT NULL, to_currency text NOT NULL,
  rate_date date NOT NULL, rate numeric(18,8) NOT NULL CHECK (rate > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, from_currency, to_currency, rate_date)
);
CREATE INDEX exchange_rate_lookup_idx ON exchange_rate (tenant_id, from_currency, to_currency, rate_date DESC);
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['currency','fiscal_year','exchange_rate'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO hass_app', t);
  END LOOP;
END $$;
