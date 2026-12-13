-- M7-T01: cấu hình mua/bán theo tenant (§4.10 allowance, M7-T05 credit limit).
CREATE TABLE trading_setting (
  tenant_id uuid PRIMARY KEY REFERENCES tenant(id),
  over_delivery_allowance_percent numeric(9,4) NOT NULL DEFAULT 0
    CHECK (over_delivery_allowance_percent >= 0),
  over_billing_allowance_percent numeric(9,4) NOT NULL DEFAULT 0
    CHECK (over_billing_allowance_percent >= 0),
  over_receipt_allowance_percent numeric(9,4) NOT NULL DEFAULT 0
    CHECK (over_receipt_allowance_percent >= 0),
  credit_limit_action text NOT NULL DEFAULT 'Block'
    CHECK (credit_limit_action IN ('Block','Warn','Ignore')),
  po_approval_threshold numeric(18,4) NOT NULL DEFAULT 0
    CHECK (po_approval_threshold >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE trading_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE trading_setting FORCE ROW LEVEL SECURITY;
CREATE POLICY trading_setting_tenant_isolation ON trading_setting
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON trading_setting TO hass_app;

-- Truy vấn tiến độ mapping theo dòng nguồn/root (§4.10).
CREATE INDEX document_child_source_line_idx
  ON document_child (tenant_id, (data->>'source_line_id'));
CREATE INDEX document_child_so_line_idx
  ON document_child (tenant_id, (data->>'sales_order_line_id'));
CREATE INDEX document_child_po_line_idx
  ON document_child (tenant_id, (data->>'purchase_order_line_id'));
