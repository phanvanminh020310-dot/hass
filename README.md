# Hass ERP

ERP SaaS đa tenant: nghiệp vụ lõi kiểu ERPNext/Frappe, giao diện kiểu Linear.
Đặc tả đầy đủ: [AGENTS.md](AGENTS.md). Lộ trình: [TASKS.md](TASKS.md). Hiện trạng: [STATE.md](STATE.md).

## Chạy dev

```bash
pnpm install
docker compose up -d postgres        # hoặc đặt DATABASE_URL tới Postgres 16 sẵn có
cp .env.example .env                 # điền JWT_SECRET, DATABASE_URL
pnpm db:migrate
pnpm db:seed:dev
pnpm dev                             # web + api
```

## Kiểm chứng

```bash
pnpm verify      # typecheck + lint + test (unit+integration, Postgres thật) + build
pnpm test:e2e    # Playwright
bash scripts/ci.sh
```

Test nghiệp vụ dùng PostgreSQL thật: embedded-postgres tại máy không có Docker,
Testcontainers khi `TESTKIT_USE_TESTCONTAINERS=1`, hoặc `DATABASE_URL` (xem DECISIONS.md ADR-001).

## Tài khoản seed dev (chỉ dev/test)

Sau `pnpm db:seed:dev`, mật khẩu chung `hass-dev`:
`admin@mau.local` (System Manager), `ketoan@mau.local` (Accountant),
`banhang@mau.local` (Sales User), `kho@mau.local` (Stock User).
Đăng nhập trả access token (1 giờ) + refresh token xoay vòng (30 ngày);
2FA TOTP, API key theo scope và webhook HMAC quản lý qua `/auth/*` (M10-T01).
