-- M6-X2: Putaway rule (ERPNext Putaway Rule) — gợi ý kho cất hàng theo
-- mặt hàng hoặc nhóm mặt hàng, ưu tiên rule mặt hàng rồi priority thấp.
CREATE TABLE putaway_rule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  item_id uuid REFERENCES item(id),
  item_group_id uuid REFERENCES item_group(id),
  warehouse_id uuid NOT NULL REFERENCES warehouse(id),
  priority integer NOT NULL DEFAULT 1 CHECK (priority > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((item_id IS NULL) <> (item_group_id IS NULL))
);
CREATE UNIQUE INDEX putaway_rule_item_idx
  ON putaway_rule (tenant_id, item_id) WHERE item_id IS NOT NULL;
CREATE UNIQUE INDEX putaway_rule_group_idx
  ON putaway_rule (tenant_id, item_group_id) WHERE item_group_id IS NOT NULL;
ALTER TABLE putaway_rule ENABLE ROW LEVEL SECURITY;
ALTER TABLE putaway_rule FORCE ROW LEVEL SECURITY;
CREATE POLICY putaway_rule_tenant_isolation ON putaway_rule
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON putaway_rule TO hass_app;
