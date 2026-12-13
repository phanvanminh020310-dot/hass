-- M8-T01: tài sản cố định — bản chiếu asset_record, lịch khấu hao,
-- sổ sự kiện tài sản append-only (§4.9, P2/P5).
CREATE TABLE asset_record (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  document_id uuid NOT NULL,
  name text NOT NULL,
  company_id uuid NOT NULL REFERENCES company(id),
  category text NOT NULL,
  status text NOT NULL DEFAULT 'in_use'
    CHECK (status IN ('in_use','disposed','cancelled')),
  cost numeric(18,4) NOT NULL CHECK (cost > 0),
  salvage_value numeric(18,4) NOT NULL DEFAULT 0 CHECK (salvage_value >= 0),
  accumulated_depreciation numeric(18,4) NOT NULL DEFAULT 0
    CHECK (accumulated_depreciation >= 0),
  purchase_date date NOT NULL,
  available_for_use_date date NOT NULL,
  location text,
  custodian text,
  supplier text,
  purchase_invoice text,
  fixed_asset_account_id uuid,
  accumulated_account_id uuid,
  depreciation_expense_account_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);
CREATE INDEX asset_record_company_status_idx
  ON asset_record (tenant_id, company_id, status);

CREATE TABLE depreciation_schedule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  asset_name text NOT NULL,
  schedule_idx int NOT NULL CHECK (schedule_idx > 0),
  schedule_date date NOT NULL,
  amount numeric(18,4) NOT NULL CHECK (amount >= 0),
  accumulated_after numeric(18,4) NOT NULL,
  net_book_value_after numeric(18,4) NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','posted','cancelled')),
  posted_voucher text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, asset_name, schedule_idx)
);
CREATE INDEX depreciation_schedule_due_idx
  ON depreciation_schedule (tenant_id, status, schedule_date);

CREATE TABLE asset_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  asset_name text NOT NULL,
  event_type text NOT NULL,
  event_date date NOT NULL,
  voucher_type text,
  voucher_id text,
  from_location text,
  to_location text,
  from_custodian text,
  to_custodian text,
  amount numeric(18,4),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX asset_event_asset_idx
  ON asset_event (tenant_id, asset_name, created_at);

CREATE OR REPLACE FUNCTION forbid_asset_event_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'asset_event là sổ append-only, không UPDATE/DELETE';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER asset_event_immutable
  BEFORE UPDATE OR DELETE ON asset_event
  FOR EACH ROW EXECUTE FUNCTION forbid_asset_event_mutation();

ALTER TABLE asset_record ENABLE ROW LEVEL SECURITY;
ALTER TABLE asset_record FORCE ROW LEVEL SECURITY;
CREATE POLICY asset_record_tenant_isolation ON asset_record
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE depreciation_schedule ENABLE ROW LEVEL SECURITY;
ALTER TABLE depreciation_schedule FORCE ROW LEVEL SECURITY;
CREATE POLICY depreciation_schedule_tenant_isolation ON depreciation_schedule
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE asset_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE asset_event FORCE ROW LEVEL SECURITY;
CREATE POLICY asset_event_tenant_isolation ON asset_event
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON asset_record TO hass_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON depreciation_schedule TO hass_app;
GRANT SELECT, INSERT ON asset_event TO hass_app;
