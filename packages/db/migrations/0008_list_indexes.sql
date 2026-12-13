CREATE INDEX document_name_trgm_idx ON document USING gin (name gin_trgm_ops);
CREATE INDEX document_tenant_doctype_name_idx ON document (tenant_id, doctype, name);
CREATE INDEX document_tenant_doctype_created_idx ON document (tenant_id, doctype, created_at, id);
