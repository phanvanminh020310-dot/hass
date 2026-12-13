#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
bash scripts/fix-pg-perms.sh
pnpm verify
pnpm test:e2e
echo "CI xanh: verify + e2e smoke đều đạt."
