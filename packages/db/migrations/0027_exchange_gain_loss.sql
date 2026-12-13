-- M5-T05: tài khoản Chênh lệch tỷ giá mặc định của company + backfill 5150
ALTER TABLE company ADD COLUMN exchange_gain_loss_account_id uuid REFERENCES account(id);

-- Tạo 5150 cho công ty đã có COA (cha 5000 Doanh thu) mà chưa có tài khoản này.
INSERT INTO account (tenant_id, company_id, account_number, name, parent_id, path,
  root_type, account_type, is_group)
SELECT parent.tenant_id, parent.company_id, '5150', 'Chênh lệch tỷ giá',
  parent.id, parent.path || 'a5150'::ltree, 'Income', 'Exchange Gain/Loss', false
FROM account parent
WHERE parent.account_number = '5000' AND parent.is_group
  AND NOT EXISTS (
    SELECT 1 FROM account a
    WHERE a.tenant_id = parent.tenant_id AND a.company_id = parent.company_id
      AND a.account_number = '5150');

UPDATE company c SET exchange_gain_loss_account_id = a.id
FROM account a
WHERE a.tenant_id = c.tenant_id AND a.company_id = c.id
  AND a.account_number = '5150' AND c.exchange_gain_loss_account_id IS NULL;
