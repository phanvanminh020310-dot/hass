-- M3-T07: Cost Center (ltree) + Accounting Dimension động
CREATE TABLE cost_center (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  company_id uuid NOT NULL REFERENCES company(id),
  code text NOT NULL, name text NOT NULL,
  parent_id uuid REFERENCES cost_center(id), path ltree NOT NULL,
  is_group boolean NOT NULL DEFAULT false, disabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, company_id, code)
);
CREATE INDEX cost_center_path_idx ON cost_center USING gist (path);
CREATE TABLE accounting_dimension (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  name text NOT NULL, label text NOT NULL, disabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);
ALTER TABLE gl_entry ADD CONSTRAINT gl_entry_cost_center_fk
  FOREIGN KEY (cost_center_id) REFERENCES cost_center(id);
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cost_center','accounting_dimension'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO hass_app', t);
  END LOOP;
END $$;
