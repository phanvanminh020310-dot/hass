-- M3-T05: Period lock (I3) + account_balance projection §4.5
CREATE TABLE period_lock (
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  company_id uuid NOT NULL REFERENCES company(id),
  lock_date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, company_id)
);
CREATE TABLE account_balance (
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  company_id uuid NOT NULL REFERENCES company(id),
  account_id uuid NOT NULL REFERENCES account(id),
  period text NOT NULL CHECK (period ~ '^\d{4}-\d{2}$'),
  debit numeric(18,4) NOT NULL DEFAULT 0,
  credit numeric(18,4) NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, company_id, account_id, period)
);
CREATE OR REPLACE FUNCTION gl_check_period_lock() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM period_lock
             WHERE tenant_id = NEW.tenant_id AND company_id = NEW.company_id
               AND NEW.posting_date <= lock_date) THEN
    RAISE EXCEPTION 'PERIOD_CLOSED: kỳ kế toán đã khóa đến ngày ghi sổ %', NEW.posting_date;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER gl_period_lock BEFORE INSERT ON gl_entry
  FOR EACH ROW EXECUTE FUNCTION gl_check_period_lock();
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['period_lock','account_balance'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO hass_app', t);
  END LOOP;
END $$;
