-- M6-T04: Repost backdated §4.7 bước 1-5.
-- SLE gốc append-only (P2) nên giá trị tính lại ghi vào stock_repost_correction
-- (cũng append-only); giá trị hiệu lực = correction mới nhất nếu có, ngược lại SLE gốc.
-- Chênh lệch giá vốn ghi GL điều chỉnh cặp mới, không sửa bút toán cũ.
ALTER TABLE company
  ADD COLUMN stock_account_id uuid REFERENCES account(id),
  ADD COLUMN cogs_account_id uuid REFERENCES account(id),
  ADD COLUMN srbnb_account_id uuid REFERENCES account(id),
  ADD COLUMN stock_adjustment_account_id uuid REFERENCES account(id);

ALTER TABLE stock_ledger_entry
  ADD COLUMN counter_account_id uuid REFERENCES account(id),
  ADD COLUMN stock_account_id uuid REFERENCES account(id),
  ADD COLUMN posting_date date;

CREATE SEQUENCE stock_repost_correction_seq;
CREATE TABLE stock_repost_correction (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  company_id uuid NOT NULL REFERENCES company(id),
  item_id uuid NOT NULL REFERENCES item(id),
  warehouse_id uuid NOT NULL REFERENCES warehouse(id),
  ledger_entry_id uuid NOT NULL REFERENCES stock_ledger_entry(id),
  inserted_entry_id uuid REFERENCES stock_ledger_entry(id),
  valuation_rate numeric NOT NULL,
  qty_after_transaction numeric NOT NULL,
  stock_value numeric NOT NULL,
  stock_value_difference numeric NOT NULL,
  cost numeric NOT NULL DEFAULT 0,
  created_seq bigint NOT NULL DEFAULT nextval('stock_repost_correction_seq'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (qty_after_transaction <> 0 OR stock_value = 0)
);
CREATE INDEX stock_repost_correction_entry_idx
  ON stock_repost_correction (tenant_id, ledger_entry_id, created_seq DESC);

CREATE OR REPLACE FUNCTION stock_repost_correction_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'stock_repost_correction append-only: cấm % bản ghi điều chỉnh repost', TG_OP;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER stock_repost_correction_no_update
  BEFORE UPDATE ON stock_repost_correction
  FOR EACH ROW EXECUTE FUNCTION stock_repost_correction_immutable();
CREATE TRIGGER stock_repost_correction_no_delete
  BEFORE DELETE ON stock_repost_correction
  FOR EACH ROW EXECUTE FUNCTION stock_repost_correction_immutable();

-- Job nền khi số entry bị ảnh hưởng > 500 (§4.7 bước 5): chứng từ ở trạng thái
-- "reposting", UI hiển thị banner từ bảng này; payload là movement chờ áp dụng.
CREATE TABLE stock_repost_job (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  company_id uuid NOT NULL REFERENCES company(id),
  item_id uuid NOT NULL REFERENCES item(id),
  warehouse_id uuid NOT NULL REFERENCES warehouse(id),
  voucher_type text NOT NULL, voucher_id text NOT NULL,
  status text NOT NULL DEFAULT 'reposting'
    CHECK (status IN ('reposting','done','failed','cancelled')),
  affected_count int NOT NULL DEFAULT 0,
  payload jsonb NOT NULL,
  result_entry_id uuid REFERENCES stock_ledger_entry(id),
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_repost_job_status_idx
  ON stock_repost_job (tenant_id, status, created_at);
CREATE INDEX stock_repost_job_voucher_idx
  ON stock_repost_job (tenant_id, voucher_type, voucher_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stock_repost_correction','stock_repost_job'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO hass_app', t);
  END LOOP;
END $$;
GRANT USAGE, SELECT ON SEQUENCE stock_repost_correction_seq TO hass_app;
