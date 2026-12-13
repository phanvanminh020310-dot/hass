-- M6-T01: Kho §4.7 — Warehouse (ltree), Bin, Stock Ledger Entry, Stock Layer (FIFO).
-- SLE append-only (P2): hủy = entry đảo reverses_entry_id, cấm UPDATE/DELETE bằng trigger.
-- Số lượng/giá/giá trị dùng numeric không giới hạn precision: valuation_rate = value/qty
-- có thể lặp vô hạn, cắt precision ở DB sẽ làm Σ layer lệch stock_value.
ALTER TABLE item ADD COLUMN allow_negative_stock boolean NOT NULL DEFAULT false;

CREATE TABLE warehouse (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  company_id uuid NOT NULL REFERENCES company(id),
  name text NOT NULL, code text NOT NULL,
  parent_id uuid REFERENCES warehouse(id),
  path ltree NOT NULL,
  is_group boolean NOT NULL DEFAULT false,
  disabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, company_id, name),
  UNIQUE (tenant_id, company_id, code)
);
CREATE INDEX warehouse_path_gist_idx ON warehouse USING gist (path);
CREATE INDEX warehouse_company_idx ON warehouse (tenant_id, company_id, path);

CREATE SEQUENCE stock_ledger_creation_seq;
CREATE TABLE stock_ledger_entry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  company_id uuid NOT NULL REFERENCES company(id),
  item_id uuid NOT NULL REFERENCES item(id),
  warehouse_id uuid NOT NULL REFERENCES warehouse(id),
  posting_datetime timestamptz NOT NULL,
  creation_seq bigint NOT NULL DEFAULT nextval('stock_ledger_creation_seq'),
  actual_qty numeric NOT NULL CHECK (actual_qty <> 0),
  incoming_rate numeric CHECK (incoming_rate IS NULL OR incoming_rate >= 0),
  valuation_rate numeric NOT NULL,
  qty_after_transaction numeric NOT NULL,
  stock_value numeric NOT NULL,
  stock_value_difference numeric NOT NULL,
  voucher_type text NOT NULL, voucher_id text NOT NULL, voucher_line_id text,
  batch_id text, serial_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  reverses_entry_id uuid REFERENCES stock_ledger_entry(id),
  remarks text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (qty_after_transaction <> 0 OR stock_value = 0)
);
CREATE INDEX stock_ledger_item_wh_idx
  ON stock_ledger_entry (tenant_id, item_id, warehouse_id, posting_datetime, creation_seq);
CREATE INDEX stock_ledger_voucher_idx
  ON stock_ledger_entry (tenant_id, voucher_type, voucher_id);
CREATE INDEX stock_ledger_reverses_idx
  ON stock_ledger_entry (tenant_id, reverses_entry_id) WHERE reverses_entry_id IS NOT NULL;

CREATE OR REPLACE FUNCTION stock_ledger_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'stock_ledger_entry append-only: cấm % bản ghi sổ cái kho', TG_OP;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER stock_ledger_no_update BEFORE UPDATE ON stock_ledger_entry
  FOR EACH ROW EXECUTE FUNCTION stock_ledger_immutable();
CREATE TRIGGER stock_ledger_no_delete BEFORE DELETE ON stock_ledger_entry
  FOR EACH ROW EXECUTE FUNCTION stock_ledger_immutable();

-- Bin là bản chiếu tồn hiện tại (projection), cập nhật cùng transaction với SLE (P2/P4).
CREATE TABLE bin (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  company_id uuid NOT NULL REFERENCES company(id),
  item_id uuid NOT NULL REFERENCES item(id),
  warehouse_id uuid NOT NULL REFERENCES warehouse(id),
  actual_qty numeric NOT NULL DEFAULT 0,
  stock_value numeric NOT NULL DEFAULT 0,
  valuation_rate numeric NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bin_tenant_item_warehouse_key UNIQUE (tenant_id, item_id, warehouse_id),
  CHECK (actual_qty <> 0 OR stock_value = 0)
);
CREATE INDEX bin_warehouse_idx ON bin (tenant_id, warehouse_id);

-- Layer FIFO là bản chiếu của các lần nhập chưa xuất hết; seq giữ thứ tự nhập (cũ nhất trước).
CREATE SEQUENCE stock_layer_seq;
CREATE TABLE stock_layer (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  company_id uuid NOT NULL REFERENCES company(id),
  item_id uuid NOT NULL REFERENCES item(id),
  warehouse_id uuid NOT NULL REFERENCES warehouse(id),
  remaining_qty numeric NOT NULL CHECK (remaining_qty > 0),
  rate numeric NOT NULL CHECK (rate >= 0),
  receipt_ledger_id uuid NOT NULL REFERENCES stock_ledger_entry(id),
  seq bigint NOT NULL DEFAULT nextval('stock_layer_seq'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stock_layer_receipt_key UNIQUE (tenant_id, receipt_ledger_id)
);
CREATE INDEX stock_layer_fifo_idx
  ON stock_layer (tenant_id, item_id, warehouse_id, seq);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['warehouse','stock_ledger_entry','bin','stock_layer'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO hass_app', t);
  END LOOP;
END $$;
GRANT USAGE, SELECT ON SEQUENCE stock_ledger_creation_seq, stock_layer_seq TO hass_app;
