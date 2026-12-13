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

## Vận hành bằng Docker Compose

```bash
cp .env.example .env   # đổi JWT_SECRET, POSTGRES_PASSWORD; SEED_DEV=1 nếu muốn dữ liệu mẫu lần đầu
docker compose up -d --build
# Web http://localhost:3000, API http://localhost:4000/health
docker compose logs -f api
docker compose down    # giữ volume dữ liệu; thêm -v là xóa sạch
```

API tự chạy migration khi khởi động. `HASS_API_URL` là URL trình duyệt gọi
tới API (mặc định `http://localhost:4000`), `CORS_ORIGINS` phải chứa origin
của web. Đính kèm lưu volume `hass_attachments` hoặc S3-compatible khi đặt
`STORAGE_DRIVER=s3` + `S3_*`. Image API dùng Playwright/Chromium cho PDF.

## Backup / restore

```bash
DATABASE_URL=postgres://... bash scripts/backup-restore.sh backup backup.dump
DATABASE_URL=postgres://... bash scripts/backup-restore.sh restore backup.dump
```

Ưu tiên `pg_dump -Fc`/`pg_restore`; máy không có binary (dev/test embedded
Postgres) dùng fallback logical JSON (`scripts/backup-restore.mjs`, đuôi
`.json`). Diễn tập khôi phục định kỳ và lưu bản sao ngoài máy chủ.

## Quan sát

- `GET /health`: kiểm DB + phiên bản migration (503 khi DB lỗi/chưa migrate).
- `GET /metrics`: Prometheus text; đặt `METRICS_TOKEN` để yêu cầu header
  `x-metrics-token`.
- Tracing OTLP/console: `OTEL_ENABLED=1`, tùy chọn
  `OTEL_EXPORTER_OTLP_ENDPOINT=https://collector:4318` (tắt mặc định).

## Hiệu năng

`node scripts/load-test.mjs` (Node thay k6 khi máy không có k6; chỉnh
`LOAD_DOCS/LOAD_GL/LOAD_USERS`). Số đo gần nhất và điều kiện máy ở STATE.md
mục M10-T07.

## Bảo mật

Checklist OWASP và giới hạn còn lại: [docs/security-owasp.md](docs/security-owasp.md).
Trước production: TLS/HSTS ở reverse proxy, xoay `JWT_SECRET`, quét CVE,
egress allowlist cho webhook, rate limit kho chung khi nhiều instance.

## Localization Việt Nam [CẦN KẾ TOÁN XÁC NHẬN]

Mẫu COA TT133/TT99 trong hệ thống là **khung cấu hình chọn được** dựa trên
COA mẫu hiện có, trạng thái `awaiting_accountant_confirmation` — chưa khẳng
định tuân thủ thông tư; kế toán doanh nghiệp phải xác nhận/điều chỉnh danh
mục tài khoản trước khi dùng thật. Hóa đơn điện tử là hook tích hợp (cấu
hình nhà cung cấp, payload mapping, hàng đợi outbox, trạng thái phát hành),
chưa gọi nhà cung cấp thật và chưa khẳng định định dạng pháp lý.
