#!/usr/bin/env bash
# Backup/restore Hass ERP (M10-T05).
# Ưu tiên pg_dump -Fc / pg_restore (chuẩn vận hành, có trong image postgres:16
# và máy cài postgresql-client). Máy không có binary (embedded PG cho test/dev)
# dùng fallback logical JSON qua node+pg: scripts/backup-restore.mjs.
# Dùng: DATABASE_URL=postgres://... bash scripts/backup-restore.sh backup <file>
#       DATABASE_URL=postgres://... bash scripts/backup-restore.sh restore <file>
# PG_DUMP_BIN/PG_RESTORE_BIN ghi đè đường dẫn binary nếu cần.
set -euo pipefail
CMD="${1:-}"; FILE="${2:-}"
if [ -z "$CMD" ] || [ -z "$FILE" ] || [ -z "${DATABASE_URL:-}" ]; then
  echo "Dùng: DATABASE_URL=... $0 backup|restore <file>" >&2; exit 2
fi
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
case "$CMD" in
  backup)
    DUMP_BIN="${PG_DUMP_BIN:-$(command -v pg_dump || true)}"
    if [ -n "$DUMP_BIN" ]; then
      "$DUMP_BIN" -Fc --no-owner -f "$FILE" "$DATABASE_URL"
      echo "Backup pg_dump xong: $FILE"
    else
      echo "Không thấy pg_dump, dùng fallback logical JSON (node+pg)" >&2
      node "$ROOT/scripts/backup-restore.mjs" backup "$FILE"
    fi
    ;;
  restore)
    # File JSON fallback nhận diện bằng đuôi .json hoặc nội dung bắt đầu bằng {
    if [ "${FILE##*.}" = "json" ] || head -c 1 "$FILE" 2>/dev/null | grep -q '{'; then
      node "$ROOT/scripts/backup-restore.mjs" restore "$FILE"
    else
      RESTORE_BIN="${PG_RESTORE_BIN:-$(command -v pg_restore || true)}"
      if [ -z "$RESTORE_BIN" ]; then
        echo "Không thấy pg_restore để khôi phục file custom-format: $FILE" >&2; exit 1
      fi
      "$RESTORE_BIN" --clean --if-exists --no-owner -d "$DATABASE_URL" "$FILE"
      echo "Restore pg_restore xong: $FILE"
    fi
    ;;
  *) echo "Lệnh không rõ: $CMD (backup|restore)" >&2; exit 2 ;;
esac
