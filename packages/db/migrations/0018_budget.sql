-- M3-X3: Ngân sách theo tài khoản/cost center/năm tài chính
CREATE TABLE budget (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  company_id uuid NOT NULL REFERENCES company(id),
  account_id uuid NOT NULL REFERENCES account(id),
  cost_center_id uuid REFERENCES cost_center(id),
  fiscal_year int NOT NULL,
  amount numeric(18,4) NOT NULL CHECK (amount >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX budget_unique_idx ON budget
  (tenant_id, company_id, account_id, COALESCE(cost_center_id, '00000000-0000-0000-0000-000000000000'::uuid), fiscal_year);
ALTER TABLE budget ENABLE ROW LEVEL SECURITY;
ALTER TABLE budget FORCE ROW LEVEL SECURITY;
CREATE POLICY budget_tenant_isolation ON budget
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON budget TO hass_app;
