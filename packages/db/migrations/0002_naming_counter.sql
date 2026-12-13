CREATE TABLE naming_counter (
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  series_key text NOT NULL,
  current bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, series_key)
);

ALTER TABLE naming_counter ENABLE ROW LEVEL SECURITY;
ALTER TABLE naming_counter FORCE ROW LEVEL SECURITY;
CREATE POLICY naming_counter_tenant_isolation ON naming_counter
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON naming_counter TO hass_app;
