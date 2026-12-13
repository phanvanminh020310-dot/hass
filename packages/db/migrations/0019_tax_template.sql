-- M4-T02: Tax template, Item Tax, withholding
CREATE TABLE tax_template (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  name text NOT NULL,
  kind text NOT NULL DEFAULT 'SELLING' CHECK (kind IN ('SELLING','BUYING','ITEM')),
  company_id uuid REFERENCES company(id),
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);
CREATE TABLE tax_template_row (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  template_id uuid NOT NULL REFERENCES tax_template(id) ON DELETE CASCADE,
  idx int NOT NULL,
  charge_type text NOT NULL CHECK (charge_type IN
    ('ON_NET_TOTAL','ON_PREVIOUS_ROW_AMOUNT','ON_PREVIOUS_ROW_TOTAL','ACTUAL')),
  rate numeric(18,4) NOT NULL DEFAULT 0,
  amount numeric(18,4) NOT NULL DEFAULT 0,
  row_id int,
  account_head text,
  description text,
  included_in_print_rate boolean NOT NULL DEFAULT false,
  add_deduct text NOT NULL DEFAULT 'Add' CHECK (add_deduct IN ('Add','Deduct')),
  UNIQUE (template_id, idx)
);
CREATE TABLE item_tax (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  item_code text NOT NULL,
  account_head text NOT NULL,
  rate numeric(18,4) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, item_code, account_head)
);
CREATE TABLE withholding_category (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  name text NOT NULL,
  rate numeric(18,4) NOT NULL DEFAULT 0,
  account_head text,
  threshold numeric(18,4) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tax_template','tax_template_row','item_tax','withholding_category'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO hass_app', t);
  END LOOP;
END $$;
