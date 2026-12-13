-- M5-T01: Sổ cái thanh toán §4.8 — append-only, outstanding = Σ amount theo against_voucher.
-- Quy ước dấu (ADR-010): hóa đơn ghi +grand_total; phân bổ thanh toán ghi âm;
-- credit/debit note ghi grand_total âm vào hóa đơn gốc; hủy = entry đảo.
CREATE TABLE payment_ledger_entry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  company_id uuid NOT NULL REFERENCES company(id),
  party_type text NOT NULL, party_id text NOT NULL,
  voucher_type text NOT NULL, voucher_id text NOT NULL,
  against_voucher_type text NOT NULL, against_voucher_id text NOT NULL,
  amount numeric(18,4) NOT NULL CHECK (amount <> 0),
  amount_in_company_currency numeric(18,4) NOT NULL,
  currency text NOT NULL DEFAULT 'VND',
  due_date date, posting_date date NOT NULL,
  account_id uuid REFERENCES account(id),
  reverses_entry_id uuid,
  remarks text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payment_ledger_against_idx
  ON payment_ledger_entry (tenant_id, against_voucher_type, against_voucher_id);
CREATE INDEX payment_ledger_voucher_idx
  ON payment_ledger_entry (tenant_id, voucher_type, voucher_id);
CREATE INDEX payment_ledger_party_idx
  ON payment_ledger_entry (tenant_id, company_id, party_type, party_id, due_date);

CREATE OR REPLACE FUNCTION payment_ledger_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'payment_ledger_entry append-only: cấm % bản ghi sổ cái thanh toán', TG_OP;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER payment_ledger_no_update BEFORE UPDATE ON payment_ledger_entry
  FOR EACH ROW EXECUTE FUNCTION payment_ledger_immutable();
CREATE TRIGGER payment_ledger_no_delete BEFORE DELETE ON payment_ledger_entry
  FOR EACH ROW EXECUTE FUNCTION payment_ledger_immutable();

ALTER TABLE payment_ledger_entry ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_ledger_entry FORCE ROW LEVEL SECURITY;
CREATE POLICY payment_ledger_tenant_isolation ON payment_ledger_entry
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON payment_ledger_entry TO hass_app;

-- Backfill hóa đơn đã ghi sổ trước M5 để outstanding có nguồn sự thật từ ledger.
INSERT INTO payment_ledger_entry
  (tenant_id, company_id, party_type, party_id, voucher_type, voucher_id,
   against_voucher_type, against_voucher_id, amount, amount_in_company_currency,
   currency, due_date, posting_date, remarks)
SELECT d.tenant_id, c.id,
  CASE WHEN d.doctype = 'Sales Invoice' THEN 'Customer' ELSE 'Supplier' END,
  COALESCE(d.data->>'customer', d.data->>'supplier', ''),
  d.doctype, d.name,
  d.doctype,
  CASE WHEN d.data->>'is_return' = 'true' AND d.data->>'return_against' IS NOT NULL
       THEN d.data->>'return_against' ELSE d.name END,
  (d.data->>'grand_total')::numeric,
  (d.data->>'grand_total')::numeric * CASE
    WHEN d.data->>'exchange_rate' ~ '^[0-9]+(\.[0-9]+)?$'
    THEN (d.data->>'exchange_rate')::numeric ELSE 1 END,
  COALESCE(d.data->>'currency', 'VND'),
  COALESCE(NULLIF(d.data->>'due_date', '')::date, (d.data->>'posting_date')::date),
  (d.data->>'posting_date')::date,
  'Backfill M5-T01'
FROM document d
JOIN company c ON c.tenant_id = d.tenant_id AND c.name = d.data->>'company'
WHERE d.doctype IN ('Sales Invoice', 'Purchase Invoice') AND d.docstatus = 1
  AND d.data->>'grand_total' ~ '^-?[0-9]+(\.[0-9]+)?$'
  AND (d.data->>'grand_total')::numeric <> 0
  AND d.data->>'posting_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$';
