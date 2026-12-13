-- M6-T07: Serial & Batch (bundle) + FEFO.
-- batch/serial_no là bản chiếu trạng thái; số lượng lô suy từ SLE batch_id,
-- serial_ids ghi trên SLE từng movement để truy vết và hủy khôi phục.
ALTER TABLE item
  ADD COLUMN has_batch_no boolean NOT NULL DEFAULT false,
  ADD COLUMN has_serial_no boolean NOT NULL DEFAULT false;

CREATE TABLE batch (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  item_id uuid NOT NULL REFERENCES item(id),
  batch_no text NOT NULL,
  expiry_date date,
  manufacturing_date date,
  disabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, item_id, batch_no)
);
CREATE INDEX batch_fefo_idx ON batch (tenant_id, item_id, expiry_date, batch_no);

CREATE TABLE serial_no (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  item_id uuid NOT NULL REFERENCES item(id),
  serial_no text NOT NULL,
  batch_no text,
  warehouse_id uuid REFERENCES warehouse(id),
  status text NOT NULL DEFAULT 'Active'
    CHECK (status IN ('Active','Delivered','Inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, item_id, serial_no)
);
CREATE INDEX serial_no_item_idx ON serial_no (tenant_id, item_id, status, serial_no);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['batch','serial_no'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO hass_app', t);
  END LOOP;
END $$;
