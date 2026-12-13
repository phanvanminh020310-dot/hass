CREATE TABLE document_link (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  from_doctype text NOT NULL,
  from_id uuid NOT NULL,
  from_line_id uuid,
  to_doctype text NOT NULL,
  to_id uuid NOT NULL,
  to_line_id uuid,
  qty numeric(18,4),
  amount numeric(18,4),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX document_link_from_idx ON document_link (tenant_id, from_doctype, from_id);
CREATE INDEX document_link_to_idx ON document_link (tenant_id, to_doctype, to_id);

ALTER TABLE document_link ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_link FORCE ROW LEVEL SECURITY;
CREATE POLICY document_link_tenant_isolation ON document_link
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON document_link TO hass_app;
