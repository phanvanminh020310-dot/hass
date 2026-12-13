-- M3-T02: Chart of Accounts (ltree) + tài khoản mặc định của company
CREATE TABLE account (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  company_id uuid NOT NULL REFERENCES company(id),
  account_number text NOT NULL, name text NOT NULL,
  parent_id uuid REFERENCES account(id),
  path ltree NOT NULL,
  root_type text NOT NULL CHECK (root_type IN ('Asset','Liability','Equity','Income','Expense')),
  account_type text, is_group boolean NOT NULL DEFAULT false,
  currency text, disabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, company_id, account_number)
);
CREATE INDEX account_path_gist_idx ON account USING gist (path);
CREATE INDEX account_company_idx ON account (tenant_id, company_id, path);
ALTER TABLE company
  ADD COLUMN default_receivable_account_id uuid REFERENCES account(id),
  ADD COLUMN default_payable_account_id uuid REFERENCES account(id),
  ADD COLUMN round_off_account_id uuid REFERENCES account(id),
  ADD COLUMN retained_earnings_account_id uuid REFERENCES account(id),
  ADD COLUMN temporary_opening_account_id uuid REFERENCES account(id);
ALTER TABLE account ENABLE ROW LEVEL SECURITY;
ALTER TABLE account FORCE ROW LEVEL SECURITY;
CREATE POLICY account_tenant_isolation ON account
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON account TO hass_app;
