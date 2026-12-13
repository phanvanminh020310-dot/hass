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
