-- M6-T09: Reorder level theo (item, warehouse) + Material Request tự động.
CREATE TABLE item_reorder (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  item_id uuid NOT NULL REFERENCES item(id),
  warehouse_id uuid NOT NULL REFERENCES warehouse(id),
  reorder_level numeric NOT NULL CHECK (reorder_level >= 0),
  reorder_qty numeric NOT NULL CHECK (reorder_qty > 0),
  material_request_type text NOT NULL DEFAULT 'Purchase'
    CHECK (material_request_type IN ('Purchase','Material Transfer','Manufacture')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, item_id, warehouse_id)
);
ALTER TABLE item_reorder ENABLE ROW LEVEL SECURITY;
ALTER TABLE item_reorder FORCE ROW LEVEL SECURITY;
CREATE POLICY item_reorder_tenant_isolation ON item_reorder
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON item_reorder TO hass_app;
