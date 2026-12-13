-- M10-T08: rà RLS phát hiện partition con của gl_entry chưa bật RLS riêng.
-- Truy vấn qua bảng cha đã theo policy cha, nhưng truy cập trực tiếp partition
-- phải bị chặn tương tự (phòng thủ chiều sâu).
DO $$
DECLARE part text;
BEGIN
  FOR part IN
    SELECT c.relname FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relispartition AND c.relkind = 'r'
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', part);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', part);
    IF NOT EXISTS (
      SELECT 1 FROM pg_policy WHERE polrelid = part::regclass
    ) THEN
      EXECUTE format(
        'CREATE POLICY %I ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
        part || '_tenant_isolation', part);
    END IF;
  END LOOP;
END
$$;
