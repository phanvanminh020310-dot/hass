#!/usr/bin/env bash
# Máy vòng lặp chạy root: user postgres cần quyền traverse tới binary embedded-postgres.
# Trên CI/máy thường (không root) script này không làm gì.
set -euo pipefail
if [ "$(id -u)" != "0" ]; then exit 0; fi
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
chmod o+x /home/hatch /home/hatch/workspace "$ROOT" "$ROOT/node_modules" "$ROOT/node_modules/.pnpm" 2>/dev/null || true
find "$ROOT/node_modules/.pnpm" -maxdepth 1 -name '@embedded-postgres*' -exec chmod -R o+rX {} + 2>/dev/null || true
