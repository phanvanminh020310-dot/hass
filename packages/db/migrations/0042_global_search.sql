-- M10-T03 Global search: tsvector + pg_trgm theo tenant, không dấu tiếng Việt.
CREATE EXTENSION IF NOT EXISTS unaccent;

ALTER TABLE document ADD COLUMN IF NOT EXISTS search_text text NOT NULL DEFAULT '';
ALTER TABLE document ADD COLUMN IF NOT EXISTS search_vector tsvector;

CREATE OR REPLACE FUNCTION document_search_refresh() RETURNS trigger AS $$
BEGIN
  NEW.search_text := left(unaccent(lower(
    NEW.name || ' ' || NEW.doctype || ' ' || NEW.data::text)), 1000);
  NEW.search_vector := to_tsvector('simple', NEW.search_text);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS document_search_trigger ON document;
CREATE TRIGGER document_search_trigger
  BEFORE INSERT OR UPDATE OF name, doctype, data ON document
  FOR EACH ROW EXECUTE FUNCTION document_search_refresh();

-- Backfill bản ghi cũ (trigger không chạy khi chỉ sửa cột search_*).
UPDATE document
SET search_text = left(unaccent(lower(name || ' ' || doctype || ' ' || data::text)), 1000),
    search_vector = to_tsvector('simple',
      left(unaccent(lower(name || ' ' || doctype || ' ' || data::text)), 1000));

CREATE INDEX IF NOT EXISTS document_search_vector_idx
  ON document USING gin (search_vector);
-- Không tạo gin_trgm trên search_text: chỉ mục trigram toàn văn phình WAL/đĩa
-- khi nhập hàng loạt; similarity/ILIKE vẫn chạy trong phạm vi tenant+doctype,
-- tsvector GIN là đường chính. Trigram trên name đã có từ 0008.
