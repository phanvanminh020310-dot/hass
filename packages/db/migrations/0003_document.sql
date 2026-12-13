-- Bảng chứng từ chung cho kernel: DocType metadata mô tả field,
-- dữ liệu nằm ở JSONB `data`; bảng nghiệp vụ chuyên biệt sẽ bổ sung theo module (A2).
CREATE TABLE document (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  doctype text NOT NULL,
  name text NOT NULL,
  docstatus smallint NOT NULL DEFAULT 0 CHECK (docstatus IN (0, 1, 2)),
  version int NOT NULL DEFAULT 1,
  owner_id text NOT NULL,
  amended_from text,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  custom jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, doctype, name)
);

CREATE INDEX document_tenant_doctype_idx ON document (tenant_id, doctype, docstatus);
CREATE INDEX document_data_gin_idx ON document USING gin (data);

ALTER TABLE document ENABLE ROW LEVEL SECURITY;
ALTER TABLE document FORCE ROW LEVEL SECURITY;
CREATE POLICY document_tenant_isolation ON document
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON document TO hass_app;
