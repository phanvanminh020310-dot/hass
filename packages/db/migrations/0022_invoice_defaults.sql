-- M4-T05: tài khoản mặc định doanh thu/chi phí/thuế cho hóa đơn
ALTER TABLE company
  ADD COLUMN default_income_account_id uuid REFERENCES account(id),
  ADD COLUMN default_expense_account_id uuid REFERENCES account(id),
  ADD COLUMN default_tax_account_id uuid REFERENCES account(id);
