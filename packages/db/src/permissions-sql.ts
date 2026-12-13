import type { UserPermission } from "@hass/core";

/**
 * Biên dịch User Permission thành điều kiện SQL trên cột JSONB `data` (§4.4):
 * field = ANY(allowed); bản ghi NULL vẫn thấy nếu applyToEmpty (mặc định true).
 * fieldname được kiểm tra ký tự an toàn trước khi nội suy vào SQL.
 */
export function userPermissionConditions(
  userPermissions: UserPermission[],
  startParam: number,
): { sql: string[]; params: unknown[] } {
  const sql: string[] = [];
  const params: unknown[] = [];
  let p = startParam;
  for (const up of userPermissions) {
    if (!/^[a-z][a-z0-9_]*$/.test(up.fieldname)) {
      throw new Error(`fieldname không hợp lệ: ${up.fieldname}`);
    }
    params.push(up.allowedValues);
    const condition = `data->>'${up.fieldname}' = ANY($${p}::text[])`;
    p += 1;
    if (up.applyToEmpty === false) {
      sql.push(`(${condition})`);
    } else {
      sql.push(`(data->>'${up.fieldname}' IS NULL OR ${condition})`);
    }
  }
  return { sql, params };
}
