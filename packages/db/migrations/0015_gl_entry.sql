-- M3-T03: Sổ cái chung GL §4.5 — append-only, partition theo năm, invariant I1-I4
CREATE TABLE gl_entry (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  company_id uuid NOT NULL REFERENCES company(id),
  posting_date date NOT NULL,
  account_id uuid NOT NULL REFERENCES account(id),
  party_type text, party_id text,
  cost_center_id uuid,
  debit numeric(18,4) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit numeric(18,4) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  debit_in_account_currency numeric(18,4) NOT NULL DEFAULT 0,
  credit_in_account_currency numeric(18,4) NOT NULL DEFAULT 0,
  account_currency text,
  voucher_type text NOT NULL, voucher_id text NOT NULL, voucher_line_id text,
  against text, remarks text,
  is_cancelled boolean NOT NULL DEFAULT false,
  is_opening boolean NOT NULL DEFAULT false,
  finance_book text,
  dimensions jsonb NOT NULL DEFAULT '{}'::jsonb,
  reverses_entry_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, posting_date),
  CHECK ((debit > 0) <> (credit > 0))
) PARTITION BY RANGE (posting_date);
DO $$
DECLARE y int;
BEGIN
  FOR y IN 2020..2035 LOOP
    EXECUTE format('CREATE TABLE gl_entry_%s PARTITION OF gl_entry FOR VALUES FROM (%L) TO (%L)',
      y, make_date(y,1,1), make_date(y+1,1,1));
  END LOOP;
END $$;
CREATE TABLE gl_entry_default PARTITION OF gl_entry DEFAULT;
CREATE INDEX gl_entry_account_idx ON gl_entry (tenant_id, company_id, account_id, posting_date);
CREATE INDEX gl_entry_voucher_idx ON gl_entry (tenant_id, voucher_type, voucher_id);

-- I4: append-only
CREATE OR REPLACE FUNCTION gl_entry_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'gl_entry append-only: cấm % bản ghi sổ cái', TG_OP;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER gl_entry_no_update BEFORE UPDATE ON gl_entry
  FOR EACH ROW EXECUTE FUNCTION gl_entry_immutable();
CREATE TRIGGER gl_entry_no_delete BEFORE DELETE ON gl_entry
  FOR EACH ROW EXECUTE FUNCTION gl_entry_immutable();

-- I1: Σdebit = Σcredit mỗi voucher tại commit (deferred constraint trigger trên từng partition,
-- Postgres không hỗ trợ constraint trigger trên bảng partition cha — ADR-008).
CREATE OR REPLACE FUNCTION gl_assert_balanced() RETURNS trigger AS $$
DECLARE diff numeric;
BEGIN
  SELECT COALESCE(SUM(debit) - SUM(credit), 0) INTO diff
  FROM gl_entry
  WHERE tenant_id = NEW.tenant_id AND voucher_type = NEW.voucher_type AND voucher_id = NEW.voucher_id;
  IF diff <> 0 THEN
    RAISE EXCEPTION 'UNBALANCED: voucher % % lệch %', NEW.voucher_type, NEW.voucher_id, diff;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
DO $$
DECLARE part text;
BEGIN
  FOR part IN SELECT inhrelid::regclass::text FROM pg_inherits WHERE inhparent = 'gl_entry'::regclass LOOP
    EXECUTE format('CREATE CONSTRAINT TRIGGER gl_balanced_%s AFTER INSERT ON %s
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION gl_assert_balanced()',
      replace(part, '.', '_'), part);
  END LOOP;
END $$;

-- Đánh dấu hủy qua bảng phụ, không sửa entry gốc (§4.5)
CREATE TABLE gl_entry_status (
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  entry_id uuid NOT NULL, posting_date date NOT NULL,
  is_cancelled boolean NOT NULL DEFAULT true,
  reason text, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entry_id)
);
CREATE VIEW gl_entry_view AS
  SELECT g.*, COALESCE(s.is_cancelled, g.is_cancelled) AS cancelled
  FROM gl_entry g LEFT JOIN gl_entry_status s ON s.entry_id = g.id;

ALTER TABLE gl_entry ENABLE ROW LEVEL SECURITY;
ALTER TABLE gl_entry FORCE ROW LEVEL SECURITY;
CREATE POLICY gl_entry_tenant_isolation ON gl_entry
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE gl_entry_status ENABLE ROW LEVEL SECURITY;
ALTER TABLE gl_entry_status FORCE ROW LEVEL SECURITY;
CREATE POLICY gl_entry_status_tenant_isolation ON gl_entry_status
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON gl_entry, gl_entry_status TO hass_app;
GRANT SELECT ON gl_entry_view TO hass_app;
