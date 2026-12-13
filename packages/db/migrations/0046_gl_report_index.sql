-- M10-X5: index cho general-ledger report theo tài khoản + ngày.
CREATE INDEX IF NOT EXISTS gl_entry_report_idx
  ON gl_entry (tenant_id, company_id, account_id, posting_date, created_at, id);
