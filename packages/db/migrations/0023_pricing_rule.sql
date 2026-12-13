-- M4-T08: Pricing Rule
CREATE TABLE pricing_rule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  name text NOT NULL, priority int NOT NULL DEFAULT 0,
  item_code text, item_group text, customer text, price_list text,
  min_qty numeric(18,6), max_qty numeric(18,6),
  valid_from date, valid_upto date,
  rate numeric(18,4), discount_percent numeric(18,4), discount_amount numeric(18,4),
  disabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);
ALTER TABLE pricing_rule ENABLE ROW LEVEL SECURITY;
ALTER TABLE pricing_rule FORCE ROW LEVEL SECURITY;
CREATE POLICY pricing_rule_tenant_isolation ON pricing_rule
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON pricing_rule TO hass_app;
