-- M9-T02: saved views báo cáo lưu phía server theo tenant/user (thay localStorage M2).
CREATE TABLE report_view (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  user_id text NOT NULL,
  name text NOT NULL,
  doctype text NOT NULL,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_shared boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id, doctype, name)
);
CREATE INDEX report_view_tenant_user_idx ON report_view (tenant_id, user_id, doctype);
ALTER TABLE report_view ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_view FORCE ROW LEVEL SECURITY;
CREATE POLICY report_view_tenant_isolation ON report_view
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON report_view TO hass_app;
