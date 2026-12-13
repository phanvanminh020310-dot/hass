-- M6-X3: kho in-transit + giữ chỗ tồn kho (stock reservation).
ALTER TABLE warehouse ADD COLUMN is_transit boolean NOT NULL DEFAULT false;
CREATE TABLE stock_reservation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  company_id uuid NOT NULL REFERENCES company(id),
  item_id uuid NOT NULL REFERENCES item(id),
  warehouse_id uuid NOT NULL REFERENCES warehouse(id),
  qty numeric NOT NULL CHECK (qty > 0),
  reserved_against_type text,
  reserved_against_name text,
  status text NOT NULL DEFAULT 'Active'
    CHECK (status IN ('Active','Released','Fulfilled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_reservation_active_idx
  ON stock_reservation (tenant_id, item_id, warehouse_id, status);
ALTER TABLE stock_reservation ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_reservation FORCE ROW LEVEL SECURITY;
CREATE POLICY stock_reservation_tenant_isolation ON stock_reservation
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON stock_reservation TO hass_app;
