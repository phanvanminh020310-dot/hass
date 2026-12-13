# DECISIONS.md

Ghi ADR và quyết định phát sinh trong quá trình làm (theo AGENTS.md P7, P8, P10).

## ADR-001 (M0-T02): PostgreSQL thật cho test khi không có Docker
Máy chạy vòng lặp không có Docker nên Testcontainers không chạy được tại máy.
Quyết định: testkit dùng `embedded-postgres` (tải binary PostgreSQL thật, chạy tiến trình thật)
làm mặc định tại máy; giữ helper Testcontainers (`@testcontainers/postgresql`) cho CI có Docker.
Không dùng SQLite/mock DB (tuân thủ P6/§2). docker-compose.yml vẫn là chuẩn cho dev/CI.
Thư viện ngoài §2 được phê duyệt qua ADR này: embedded-postgres, pg (driver Postgres cho
Drizzle/testkit), @types/pg.
Bổ sung ADR-001: máy vòng lặp chạy root + locale chỉ có C/C.utf8; testkit đặt
createPostgresUser khi uid=0 và initdbFlags --lc-messages=C --locale=C.utf8.
Cần chmod o+x chuỗi thư mục tới node_modules và o+rX cho @embedded-postgres để
user postgres thực thi binary (script scripts/fix-pg-perms.sh ở M0-T06).

## ADR-002 (M0-T03): thư viện phụ trợ ngoài §2
`tsx` (chạy CLI migration/seed TypeScript trực tiếp, devDependency) — không ảnh hưởng runtime sản phẩm.

## ADR-003 (M0-T04): JWT bằng `jose`
Stack §2 khóa Fastify+Zod nhưng không nêu thư viện JWT. Chọn `jose` (chuẩn, không phụ thuộc,
hỗ trợ HS256 cho auth stub M0; M10-T01 sẽ nâng cấp auth đầy đủ).

## ADR-004 (M0-T05): phụ thuộc chuẩn của shadcn/ui
shadcn/ui (§2) yêu cầu: class-variance-authority, clsx, tailwind-merge, @radix-ui/react-slot,
tailwindcss-animate, postcss, autoprefixer, @types/react, @types/react-dom. Chấp nhận như một phần của shadcn/ui.

## ADR-005 (M0-X1): `zod-to-json-schema`
§2 yêu cầu OpenAPI sinh từ Zod; dùng zod-to-json-schema để chuyển Zod schema thành JSON Schema trong tài liệu OpenAPI.

## ADR-006 (13/12/2026): Tự động liên milestone theo ủy quyền chủ dự án
Chủ dự án duyệt M0 và ủy quyền: agent tự duyệt repo, tự qua task/milestone tiếp theo,
không dừng chờ duyệt ở cổng milestone (thay điểm dừng §7). Kiểm toán §9 vẫn bắt buộc;
task P0 phát sinh làm luôn; P1/P2 trong phạm vi đặc tả cũng tự làm và ghi rõ báo cáo.
Câu hỏi nghiệp vụ không có trong đặc tả vẫn ghi STATE.md theo P10, chọn phương án an toàn, đi tiếp.

## ADR-007 (M2): Radix primitives + @hookform/resolvers
shadcn/ui (§2) cần Radix dialog/popover/checkbox/select/dropdown/separator/tooltip;
react-hook-form (§2) cần @hookform/resolvers để nối Zod. Chấp nhận như phụ thuộc chuẩn của stack khóa.

## ADR-008 (M3): Bảng chuyên biệt kế toán + Journal Entry trên document kernel
Account/GL/balance/dimension là bảng chuyên biệt (A2, invariant ở DB); Journal Entry là
document JSONB + document_child, controller hook (packages/db) ghi GL cùng transaction (P4).
Metadata JE đối chiếu cột gl_entry bằng test. Tiền dùng Decimal từ @hass/core (decimal.js §2/P3),
API trả chuỗi decimal. gl_entry partition theo năm posting_date; cân bằng ΣDr=ΣCr ép bằng
deferred constraint trigger trên từng partition (Postgres không cho constraint trigger trên
bảng partition cha) + kiểm tra trong postGL.

## ADR-009 (M4): Master data bảng chuyên biệt + hóa đơn trên document kernel
Item/UoM/Customer/Supplier/Tax template/Pricing rule là bảng chuyên biệt + RLS;
Sales/Purchase Invoice là document JSONB + child (items/taxes), controller tính
totals bằng tax engine core và ghi GL cùng transaction (P1/P4). (Ghi lại từ
STATE.md M4 — trước đây thiếu trong file này.)

## ADR-010 (M5-T01): Quy ước dấu payment ledger
`payment_ledger_entry.amount` tính theo tiền tệ của against_voucher;
`amount_in_company_currency` là giá trị quy đổi theo tỷ giá ghi sổ.
Hóa đơn submit: +grand_total (against chính nó). Phân bổ thanh toán: âm.
Credit/debit note: grand_total âm ghi vào hóa đơn gốc (against = gốc).
Hủy chứng từ: entry đảo gộp ròng theo từng against_voucher.
Outstanding = Σ amount theo against_voucher; field outstanding_amount trên
hóa đơn là bản chiếu refresh từ ledger sau mỗi thay đổi, không phải nguồn thật.
Hủy hóa đơn bị chặn (LINKED_DOCUMENTS) khi còn phân bổ thanh toán ròng
hoặc credit/debit note đang hiệu lực.

## ADR-011 (M9-T03): PDF bằng Playwright phía API
§2 khóa Playwright cho E2E; M9-T03 yêu cầu PDF chứng từ. Dùng `playwright-core`
(cùng phiên bản @playwright/test của web) trong apps/api để render HTML print
format thành PDF bằng Chromium headless phía server. Không thêm engine PDF khác.

## ADR-012 (M9-T04): pg-copy-streams cho COPY batch import
Acceptance M9-T04 yêu cầu COPY batch 50k dòng <60s. Dùng `pg-copy-streams`
(+ @types) với driver pg hiện có để COPY FROM STDIN trong cùng transaction.
Parser XLSX tự viết tối thiểu (zip/XML) để không thêm thư viện bảng tính nặng.

## ADR-013 (M10-T05): Quan sát không thư viện OTel nặng + backup fallback
§2 không liệt kê OpenTelemetry SDK; thay vì thêm bộ thư viện nặng, API tự phát
span tương thích OTLP/HTTP JSON (traceparent W3C, exporter console/OTLP, tắt mặc
định qua OTEL_ENABLED) + metrics Prometheus text trong tiến trình. Giới hạn: chưa
có auto-instrumentation DB/HTTP client, chưa sampling/batch processor chuẩn SDK.
Backup: ưu tiên pg_dump -Fc/pg_restore; máy không có binary (embedded PG dev/test)
dùng fallback logical JSON qua node+pg (cần quyền owner/superuser khi restore).
