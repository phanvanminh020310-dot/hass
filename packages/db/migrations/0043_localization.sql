-- M10-T06 Localization VN [CẦN KẾ TOÁN XÁC NHẬN]:
-- cấu hình mẫu COA (khung cấu hình, chưa khẳng định tuân thủ TT133/TT99),
-- định dạng vi-VN, hook hóa đơn điện tử (chưa gọi nhà cung cấp thật).
CREATE TABLE localization_setting (
  tenant_id uuid PRIMARY KEY REFERENCES tenant(id),
  coa_template_code text,
  locale text NOT NULL DEFAULT 'vi-VN',
  currency text NOT NULL DEFAULT 'VND',
  date_format text NOT NULL DEFAULT 'dd/MM/yyyy',
  einvoice_provider text,
  einvoice_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE einvoice_issue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  sales_invoice_id uuid NOT NULL,
  sales_invoice_name text NOT NULL,
  provider text NOT NULL,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'issued', 'failed', 'cancelled')),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  provider_ref text,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, sales_invoice_id)
);
CREATE INDEX einvoice_issue_tenant_status_idx ON einvoice_issue (tenant_id, status, created_at);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['localization_setting', 'einvoice_issue']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t || '_tenant_isolation', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO hass_app', t);
  END LOOP;
END
$$;
