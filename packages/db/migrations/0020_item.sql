-- M4-T03: Item, UoM + conversion, Item Group (ltree), Price List, Item Price
CREATE TABLE uom (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  name text NOT NULL, symbol text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);
CREATE TABLE uom_conversion (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  from_uom text NOT NULL, to_uom text NOT NULL,
  factor numeric(18,6) NOT NULL CHECK (factor > 0),
  UNIQUE (tenant_id, from_uom, to_uom)
);
CREATE TABLE item_group (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  name text NOT NULL,
  parent_id uuid REFERENCES item_group(id),
  path ltree NOT NULL,
  is_group boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);
CREATE INDEX item_group_path_idx ON item_group USING gist (path);
CREATE TABLE item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  item_code text NOT NULL, name text NOT NULL,
  item_group_id uuid REFERENCES item_group(id),
  stock_uom text NOT NULL DEFAULT 'Cái',
  is_stock_item boolean NOT NULL DEFAULT true,
  valuation_method text NOT NULL DEFAULT 'MOVING_AVERAGE'
    CHECK (valuation_method IN ('MOVING_AVERAGE','FIFO')),
  income_account text, expense_account text,
  disabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, item_code)
);
CREATE TABLE price_list (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  name text NOT NULL, currency text NOT NULL DEFAULT 'VND',
  buying boolean NOT NULL DEFAULT false, selling boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);
CREATE TABLE item_price (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  item_code text NOT NULL, price_list text NOT NULL, uom text,
  rate numeric(18,4) NOT NULL CHECK (rate >= 0),
  valid_from date NOT NULL DEFAULT CURRENT_DATE, valid_upto date,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX item_price_lookup_idx ON item_price (tenant_id, item_code, price_list, valid_from DESC);
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['uom','uom_conversion','item_group','item','price_list','item_price'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO hass_app', t);
  END LOOP;
END $$;
