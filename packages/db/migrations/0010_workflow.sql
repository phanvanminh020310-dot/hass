ALTER TABLE document ADD COLUMN workflow_state text;

CREATE TABLE workflow_task (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  doctype text NOT NULL,
  document_id uuid NOT NULL REFERENCES document(id) ON DELETE CASCADE,
  document_name text NOT NULL,
  state text NOT NULL,
  assigned_role text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE INDEX workflow_task_inbox_idx
  ON workflow_task (tenant_id, assigned_role, status, created_at);

ALTER TABLE workflow_task ENABLE ROW LEVEL SECURITY;
ALTER TABLE workflow_task FORCE ROW LEVEL SECURITY;
CREATE POLICY workflow_task_tenant_isolation ON workflow_task
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON workflow_task TO hass_app;
