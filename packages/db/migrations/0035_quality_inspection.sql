-- M6-X4: cờ yêu cầu kiểm tra chất lượng trước nhập/xuất (ERPNext Item).
ALTER TABLE item ADD COLUMN inspection_required_before_purchase
  boolean NOT NULL DEFAULT false;
ALTER TABLE item ADD COLUMN inspection_required_before_delivery
  boolean NOT NULL DEFAULT false;
