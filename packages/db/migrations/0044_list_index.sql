-- M10-T07: đo tải 100k document cho thấy list mặc định ORDER BY name, id
-- không khớp index (tenant_id, doctype, name) nên phải sort toàn bộ trước LIMIT.
-- Index gồm id để keyset pagination đi thẳng theo index.
CREATE INDEX IF NOT EXISTS document_tenant_doctype_name_id_idx
  ON document (tenant_id, doctype, name, id);
CREATE INDEX IF NOT EXISTS document_tenant_doctype_status_name_id_idx
  ON document (tenant_id, doctype, docstatus, name, id);
