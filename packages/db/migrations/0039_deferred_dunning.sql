-- M9-X1/X2: doanh thu chưa thực hiện + nhắc nợ (P2 cũ M4-X4/X5).
CREATE TABLE deferred_revenue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  company_id uuid NOT NULL REFERENCES company(id),
  invoice_name text NOT NULL,
  total_amount numeric(18,4) NOT NULL CHECK (total_amount > 0),
  recognized_amount numeric(18,4) NOT NULL DEFAULT 0 CHECK (recognized_amount >= 0),
  start_date date NOT NULL,
  months int NOT NULL CHECK (months > 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, invoice_name)
);
CREATE TABLE deferred_revenue_entry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  schedule_id uuid NOT NULL REFERENCES deferred_revenue(id),
  period text NOT NULL,
  amount numeric(18,4) NOT NULL CHECK (amount > 0),
  posting_date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, schedule_id, period)
);
CREATE TABLE dunning_notice (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  company_id uuid NOT NULL REFERENCES company(id),
  customer_id text NOT NULL,
  invoice_name text NOT NULL,
  level int NOT NULL CHECK (level BETWEEN 1 AND 3),
  outstanding_amount numeric(18,4) NOT NULL,
  due_date date NOT NULL,
  notice_date date NOT NULL,
  status text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','paid','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, invoice_name, level)
);
CREATE INDEX deferred_revenue_company_idx ON deferred_revenue (tenant_id, company_id, status);
CREATE INDEX dunning_notice_company_idx ON dunning_notice (tenant_id, company_id, status);
ALTER TABLE deferred_revenue ENABLE ROW LEVEL SECURITY;
ALTER TABLE deferred_revenue FORCE ROW LEVEL SECURITY;
CREATE POLICY deferred_revenue_tenant_isolation ON deferred_revenue
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE deferred_revenue_entry ENABLE ROW LEVEL SECURITY;
ALTER TABLE deferred_revenue_entry FORCE ROW LEVEL SECURITY;
CREATE POLICY deferred_revenue_entry_tenant_isolation ON deferred_revenue_entry
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE dunning_notice ENABLE ROW LEVEL SECURITY;
ALTER TABLE dunning_notice FORCE ROW LEVEL SECURITY;
CREATE POLICY dunning_notice_tenant_isolation ON dunning_notice
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON deferred_revenue, deferred_revenue_entry, dunning_notice TO hass_app;
