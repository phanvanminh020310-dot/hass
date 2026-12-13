-- M5-T07: Tài khoản ngân hàng + giao dịch sao kê
CREATE TABLE bank_account (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  company_id uuid NOT NULL REFERENCES company(id),
  bank_name text NOT NULL, account_name text NOT NULL, account_number text NOT NULL,
  iban text, currency text NOT NULL DEFAULT 'VND',
  gl_account_id uuid REFERENCES account(id),
  is_company_account boolean NOT NULL DEFAULT true,
  disabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, company_id, account_number)
);
CREATE TABLE bank_transaction (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  company_id uuid NOT NULL REFERENCES company(id),
  bank_account_id uuid NOT NULL REFERENCES bank_account(id),
  posting_date date NOT NULL,
  amount numeric(18,4) NOT NULL CHECK (amount <> 0),
  currency text NOT NULL DEFAULT 'VND',
  reference_no text, description text,
  party_type text, party_id text,
  status text NOT NULL DEFAULT 'Unreconciled'
    CHECK (status IN ('Unreconciled','Reconciled')),
  payment_entry_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bank_transaction_account_idx
  ON bank_transaction (tenant_id, bank_account_id, posting_date);
CREATE UNIQUE INDEX bank_transaction_dedup_idx
  ON bank_transaction (tenant_id, bank_account_id, posting_date, amount, reference_no)
  WHERE reference_no IS NOT NULL;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['bank_account','bank_transaction'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)
       WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t || '_tenant_isolation', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO hass_app', t);
  END LOOP;
END $$;
