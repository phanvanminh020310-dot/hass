CREATE TABLE document_child (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  parent_id uuid NOT NULL REFERENCES document(id) ON DELETE CASCADE,
  fieldname text NOT NULL,
  idx int NOT NULL,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, parent_id, fieldname, idx)
);

CREATE INDEX document_child_parent_idx ON document_child (tenant_id, parent_id, fieldname, idx);

ALTER TABLE document_child ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_child FORCE ROW LEVEL SECURITY;
CREATE POLICY document_child_tenant_isolation ON document_child
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON document_child TO hass_app;
