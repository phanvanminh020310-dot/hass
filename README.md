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
pnpm dev                             # web http://localhost:3000 + api http://localhost:4000
# kiểm tra: mở http://localhost:4000/health (200) rồi đăng nhập ở web
```

## Dữ liệu demo dev (tùy chọn, chỉ dev/demo)

Seed dev chỉ có danh mục mẫu + 3 công việc + 1 tài sản. Muốn màn hình có số
thật để xem thử, khi API đang chạy:

```bash
node scripts/demo-data.mjs                                  # API mặc định http://127.0.0.1:4100
HASS_API_URL=http://127.0.0.1:4000 node scripts/demo-data.mjs   # khi chạy Docker/dev cổng 4000
```

Script đăng nhập `admin@mau.local`/`hass-dev` và tạo **qua API thật** (không
ghi thẳng DB, không mock UI): 3 khách hàng, 3 mặt hàng, 3 phiếu nhập kho, 5 hóa
đơn bán đã ghi sổ (VAT 10%), 3 phiếu thu đã phân bổ, 3 tài sản, bút toán vốn/
chi phí/hàng nhận chưa có hóa đơn, 3 công việc — mọi chứng từ ghi chú `[demo]`.
Chạy lại sẽ tự bỏ qua nếu đã có dữ liệu demo. Ảnh màn hình final chụp từ dữ
liệu này: `docs/screens/final-*.png` (dashboard, danh sách chứng từ, hóa đơn,
kho, thanh toán, báo cáo tài chính, tài sản, command palette ⌘K).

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

## Vận hành bằng Docker Compose (kể cả Windows)

Cần Docker Desktop (Windows/macOS) hoặc Docker Engine (Linux), đang chạy.
Trong thư mục repo:

```powershell
# Windows PowerShell (Linux/macOS thay Copy-Item bằng cp)
Copy-Item .env.example .env
# Mở .env: đổi JWT_SECRET và POSTGRES_PASSWORD thành chuỗi bí mật của riêng bạn;
# lần đầu muốn có tài khoản/dữ liệu mẫu thì đặt SEED_DEV=1 (chỉ demo, tắt khi dùng thật)
docker compose up -d --build
docker compose ps
# Mở trình duyệt: Web http://localhost:3000  (API: http://localhost:4000/health)
# Đăng nhập mẫu (nếu SEED_DEV=1): admin@mau.local / hass-dev
# Muốn thêm dữ liệu demo có số thật (cần Node.js trên máy):
$env:HASS_API_URL="http://127.0.0.1:4000"; node scripts/demo-data.mjs
docker compose logs -f api   # xem log API (Ctrl+C để thoát xem)
docker compose down          # tắt, giữ volume dữ liệu; thêm -v là xóa sạch dữ liệu
```

Cổng mặc định: web 3000, API 4000, Postgres 5432 (đổi bằng `WEB_PORT`,
`API_PORT`, `POSTGRES_PORT` trong `.env`; đổi cổng API thì sửa cả
`HASS_API_URL` và `CORS_ORIGINS` tương ứng).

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
