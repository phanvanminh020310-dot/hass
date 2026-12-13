# STATE.md

## Hiện trạng
- Khởi tạo repo: AGENTS.md, TASKS.md, STATE.md, DECISIONS.md đã đặt ở gốc repo (13/12/2026).
- Chưa có code. Task kế tiếp: M0-T01 (scaffold monorepo pnpm+Turbo, `pnpm verify` xanh trên repo trống).

## Task vừa xong
- (chưa có)

## Task kế tiếp
- M2-T01 (phiên sau, theo ADR-006)

## Câu hỏi cho người
- (chưa có)

## Kế hoạch M0-T01
- Scaffold pnpm workspace + Turborepo: apps/web, apps/api, packages/{core,db,meta,ui,testkit}.
- TS strict base (noUncheckedIndexedAccess), ESLint flat, Prettier, Vitest.
- Scripts gốc: verify (typecheck+lint+test+build), test:e2e, db:migrate, db:seed:dev, dev.
- Mỗi package có build/typecheck/test/lint tối thiểu chạy thật; test smoke cho core.
- M0-T01 DONE: pnpm verify xanh, 28/28 tasks (typecheck+lint+test+build). Checklist §8: ĐẠT.

## Kế hoạch M0-T02
- docker-compose.yml Postgres 16 (cho máy có Docker/CI).
- packages/testkit: helper startTestDatabase() — embedded-postgres (Postgres thật) khi không có Docker; helper Testcontainers giữ cho CI.
- Test: khởi động DB thật, kết nối pg, chạy migration rỗng (CREATE TABLE), truy vấn lại.
- Lưu ý môi trường: `pnpm add` lỗi EPERM chown trên FS này; cách làm: khai báo dependency vào package.json rồi xóa node_modules+lock và `pnpm install` lại toàn bộ.
- M0-T02 DONE: docker-compose Postgres16 + testkit startTestDatabase (embedded PG thật, Testcontainers khi có Docker, DATABASE_URL override). Test kết nối+migration rỗng xanh. verify 28/28. Checklist §8: ĐẠT (không mock DB).

## Kế hoạch M0-T03
- packages/db: schema Drizzle (tenant, company, site, app_user), migration SQL 0001 (extensions ltree/pg_trgm, RLS force + policy tenant, role hass_app), runner migrate() + CLI.
- withTenant(pool, tenantId, fn): transaction + SET LOCAL ROLE hass_app + set_config app.tenant_id.
- Test RLS: tenant A không thấy dữ liệu tenant B; không set tenant thì không thấy gì.
- M0-T03 DONE: Drizzle schema core (tenant/company/site/app_user), migration 0001 RLS force+policy, withTenant, CLI migrate. Test RLS 3/3 xanh (cô lập tenant, không tenant=0 dòng, ghi chéo bị chặn). verify 28/28. Checklist §8: ĐẠT.

## Kế hoạch M0-T04
- apps/api: Fastify 5 + Zod, envelope ok/data/meta | ok:false/error{code,message,fields}, ApiError + error mapper đúng mã §3-A10.
- GET /health; auth stub JWT (jose, ADR-003): Bearer token chứa sub/tenant_id/role → request context; thiếu/sai token → 401 UNAUTHORIZED.
- Test bằng app.inject: health, lỗi validate, 401, context đúng tenant.
- M0-T04 DONE: Fastify envelope + ApiError/error mapper §3-A10, /health, auth stub JWT (sub/tenant_id/role), /me. Test 4/4 xanh. verify xanh. Checklist §8: ĐẠT.

## Kế hoạch M0-T05
- packages/ui: cn util + Button shadcn (new-york/zinc) + tokens.
- apps/web: Next.js 15 App Router, React 19, Tailwind, globals.css token Linear §5 (light+dark vars), Inter, trang trống đúng token, components.json shadcn.
- Acceptance: build xanh, trang trống đúng token.
- M0-T05 DONE: Next.js 15 + React 19 + Tailwind + shadcn/ui (Button trong packages/ui), token Linear §5 light/dark, Inter+Geist Mono, trang trống đúng token, build xanh. Sửa testkit cổng ngẫu nhiên tránh xung đột song song. verify 28/28. Checklist §8 giao diện: ĐẠT mức M0 (chưa có màn nghiệp vụ).

## Kế hoạch M0-T06
- scripts/ci.sh: fix quyền binary Postgres (máy root) + pnpm verify + pnpm test:e2e.
- Playwright trong apps/web: smoke test trang chủ (tiêu đề Hass ERP, nút Bắt đầu), webServer next start.
- M0-T06 DONE: scripts/ci.sh (fix-pg-perms + verify + e2e) chạy thành công; Playwright smoke 1/1 xanh. Checklist §8: ĐẠT.

## Kế hoạch M0-T07
- packages/db/seed/dev.ts: seedDev(pool) tạo 1 tenant, 2 company, 3 site, user theo vai trò (System Manager/Accountant/Sales User/Stock User), idempotent theo khóa tự nhiên.
- cli-seed.ts cho `pnpm db:seed:dev` (DATABASE_URL). Test: chạy seed 2 lần, đếm không đổi.
- M0-T07 DONE: seedDev 1 tenant/2 company/3 site/4 user theo vai trò, idempotent (test chạy 2 lần đếm không đổi), CLI db:seed:dev. CI xanh. Checklist §8: ĐẠT.

## Báo cáo kiểm toán milestone M0 (§9) — 13/12/2026
- Đã làm: M0-T01..T07 DONE + M0-X1 (OpenAPI từ Zod) + M0-X2 (README/.env.example) từ kiểm toán.
  Monorepo pnpm+Turbo; testkit Postgres thật (embedded/Testcontainers/DATABASE_URL);
  Drizzle+migration+RLS force với test cô lập tenant; API Fastify envelope/error/JWT;
  Next.js 15+shadcn/ui token Linear; ci.sh; seed dev idempotent.
- K1 parity nền tảng: CÓ monorepo/RLS/envelope/auth stub/seed/CI/e2e smoke.
  THIẾU (đúng lộ trình, sang M1+): metadata DocType, lifecycle, naming, phân quyền sâu, audit, workflow.
- K2 giao diện: mới có trang trống đúng token; chưa có AppShell/DataList/DocForm (M2). Điểm sơ sài: trang chủ chỉ là màn xác nhận nền tảng.
- K3 thuật toán: M0 chưa có invariant nghiệp vụ; RLS đã có test cô lập + ghi chéo bị chặn.
- Chưa làm/rủi ro: máy vòng lặp không Docker (đã có ADR-001, CI có Docker dùng Testcontainers);
  `pnpm add` lỗi EPERM trên FS này nên phải khai báo dep + reinstall (đã ghi ở trên);
  auth mới là stub JWT HS256 (M10-T01 nâng cấp); OpenAPI mới phủ /health,/me.
- Quyết định cần người: duyệt M0 để sang M1 (Kernel).
- Kết quả cuối: `bash scripts/ci.sh` xanh (pnpm verify 28/28 tasks + Playwright e2e 1/1).
- DỪNG chờ người duyệt milestone theo §7.

## Phiên M1 Kernel — 13/12/2026
- Chủ dự án duyệt M0, ủy quyền tự động liên milestone (ADR-006). Baseline `pnpm verify` xanh 28/28 trước khi làm M1.
- Kế hoạch phiên: M1-T01..T14 theo thứ tự phụ thuộc, mỗi task test-trước → verify → tự phản biện §8 → commit/push.

## Kế hoạch M1-T01
- packages/meta: types.ts (DocTypeDef/DocField §4.1), generate.ts (sinh Zod, cột list, layout form, filter chuẩn), index.ts export.
- Test: snapshot 3 DocType mẫu + fast-check dữ liệu hợp lệ luôn qua Zod, dữ liệu sai bị chặn.
- M1-T01 DONE: snapshot 3 DocType, fast-check 500 mẫu, tiền dạng chuỗi decimal (P3). Checklist §8: ĐẠT.

## Kế hoạch M1-T02
- packages/core/src/lifecycle.ts: DocStatus 0/1/2, Action save/submit/cancel/amend/delete, bảng tra duy nhất + canTransition + nextDocStatus.
- Test từng ô ma trận action × docstatus, gồm isSubmittable=false không submit được.
- M1-T02 DONE: test từng ô ma trận action×docstatus, submittable và không. Checklist §8: ĐẠT.

## Kế hoạch M1-T03
- core/naming.ts: parse pattern token {YYYY}{YY}{MM}{#####}{COMPANY_ABBR} → seriesKey + format tên.
- db migration 0002 naming_counter + RLS; db/naming.ts allocateName trong transaction của caller (rollback trả số).
- Test T-NAME: 2 luồng × 50 → 100 tên liên tục 00001..00100; rollback không hổng số.
- M1-T03 DONE: T-NAME 2×50 song song 100 tên liên tục; rollback không hổng; token COMPANY_ABBR/năm. Checklist §8: ĐẠT.

## Kế hoạch M1-T04
- migration 0003 bảng document chung (tenant, doctype, name, docstatus, version, owner, amended_from, data/custom JSONB, RLS).
- core/errors.ts KernelError mã §3-A10; db/lifecycle.ts engine save/submit/cancel/amend + hook registry, ledger hook cùng transaction.
- Test: thứ tự hook, amend -1/-2 bỏ noCopy, sửa docstatus=1 bị chặn trừ allowOnSubmit.
- M1-T04 DONE: thứ tự hook §4.2, amend -1/-2 bỏ noCopy, allowOnSubmit; db test tuần tự, pool error handler testkit. Checklist §8: ĐẠT.

## Kế hoạch M1-T05
- Optimistic lock đã có ở saveDocument (version); bổ sung test 2 PATCH đồng thời.
- migration 0004 idempotency_key (tenant, key, response JSONB, hết hạn 24h) + db/idempotency.ts claim/complete.
- apps/api idempotency helper: POST lặp cùng Idempotency-Key trả cùng kết quả, không chạy lại handler.
- M1-T05 DONE: 2 PATCH đồng thời 1 CONFLICT; POST lặp key trả kết quả cũ; sửa exports @hass/db dist/src. Checklist §8: ĐẠT.

## Kế hoạch M1-T06
- migration 0005 document_child (tenant, parent, fieldname, idx, data JSONB, RLS).
- db/child.ts syncChildren thay theo id (giữ id dòng còn, xóa dòng mất, thêm dòng mới), listChildren theo idx.
- Test thêm/sửa/xóa/đổi thứ tự giữ id.
- M1-T06 DONE: thêm/sửa/xóa/đổi thứ tự giữ id. Checklist §8: ĐẠT.

## Kế hoạch M1-T07
- core/permission.ts evaluate(user, def, doc, action) thuần: role-permission, permlevel, ifOwner, user permission theo Link, docstatus.
- core không import meta (tránh vòng): định nghĩa kiểu cấu trúc tối thiểu trong core, meta DocTypeDef khớp cấu trúc.
- Property test fast-check ma trận ≥1000 mẫu: không quyền thì không allowed; ifOwner chặn người khác.
- M1-T07 DONE: property ma trận 1500 mẫu; permlevel ẩn field; user permission Link. Checklist §8: ĐẠT.

## Kế hoạch M1-T08
- db/permissions-sql.ts: biên dịch User Permission → điều kiện SQL trên data JSONB (field = ANY, NULL theo applyToEmpty).
- db/list.ts listDocuments cơ bản (tenant+doctype+điều kiện quyền); apps/api route GET /api/:doctype với auth+pool+registry DocType, trả permissions từng bản ghi.
- Test API thật trên Postgres: user giới hạn site A không thấy bản ghi site B.
- M1-T08 DONE: user site A không thấy site B qua API thật; sửa đường dẫn migrations khi chạy từ dist. Checklist §8: ĐẠT.

## Kế hoạch M1-T09
- migration 0006 audit_log append-only + trigger chặn UPDATE/DELETE + RLS.
- db/audit.ts: diffData(old,new), writeAudit trong transaction; lifecycle ghi audit create/save/submit/cancel/amend.
- Test: sửa chứng từ sinh audit diff đúng; UPDATE/DELETE audit_log bị DB từ chối.
- M1-T09 DONE: diff đúng trường đổi; UPDATE/DELETE audit bị trigger chặn. Checklist §8: ĐẠT.

## Kế hoạch M1-T10
- migration 0007 document_link (§4.10) + RLS; db/links.ts createLink, findSubmittedReferences.
- lifecycle: cancel kiểm tra chứng từ submitted đang tham chiếu → LINKED_DOCUMENTS kèm danh sách; thêm deleteDocument (chỉ nháp, chặn khi có liên kết).
- Test: hủy chứng từ nguồn bị chặn liệt kê dòng; hủy chứng từ đích xong thì hủy nguồn được.
- M1-T10 DONE: LINKED_DOCUMENTS liệt kê tên; hủy đích xong hủy nguồn được; delete chỉ nháp. Checklist §8: ĐẠT.

## Kế hoạch M1-T11
- migration 0008 index trigram cho name + data text; db/list-query.ts queryDocuments: filter AND/OR (eq/neq/gt/lt/contains/in), sort, keyset pagination cursor, search, điều kiện quyền.
- Test filter/sort/keyset/search + 100k bản ghi trả trang <100ms.
- M1-T11 DONE: filter AND/OR, keyset không trùng, search, 100k trang <100ms. Checklist §8: ĐẠT.

## Kế hoạch M1-T12
- migration 0009 outbox (tenant, event_type, payload, processed_at) + RLS; db/outbox.ts emitOutbox, processOutboxOnce (SKIP LOCKED, idempotent), startOutboxWorker bằng pg-boss relay.
- Lifecycle phát event document.saved/submitted/cancelled cùng transaction.
- Test: rollback không có event; xử lý 2 lần handler hiệu quả 1 lần.
- M1-T12 DONE: rollback không event; xử lý idempotent; SKIP LOCKED. Checklist §8: ĐẠT.

## Kế hoạch M1-T13
- core/workflow.ts: WorkflowDef khai báo state/transition/guard/role, canWorkflowTransition, chặn tự duyệt khi cấu hình.
- migration 0010 document.workflow_state + workflow_task inbox; db/workflow.ts applyWorkflowTransition (sinh task cho role đích), listInbox.
- Test chuyển hợp lệ/không hợp lệ, tự duyệt bị chặn, inbox đúng role.
- M1-T13 DONE: chuyển hợp lệ/không hợp lệ/sai role/tự duyệt; inbox đúng role. Checklist §8: ĐẠT.

## Kế hoạch M1-T14
- db/custom-field.ts: defineCustomField tạo index biểu thức trên custom JSONB khi searchable; setCustomValues; queryByCustomField.
- Test: thêm field tùy biến, lọc theo nó, EXPLAIN cho thấy dùng index.
- M1-T14 DONE: lọc custom field đúng; EXPLAIN dùng index. Checklist §8: ĐẠT.

## Kiểm toán milestone M1 (§9) — parity checklist
- K1: copy/duplicate THIẾU → M1-X1 (P0); rename/merge THIẾU → M1-X1 rename + merge cơ bản (P0);
  comment/assign/share/tag THIẾU → M1-X2 (P0); attachment THIẾU → M1-X2 (P0, metadata file, lưu trữ object ở M10);
  import dry-run THIẾU → M1-X3 (P0); versioning metadata THIẾU → M1-X3 (P0, hash + registry).
- K2 giao diện: M1 chưa có màn hình (M2); API list đã trả permissions đúng §4.4.
- K3: property permission 1500 mẫu; naming đồng thời 100 tên; list 100k <100ms.
- M1-X1 DONE: copy bỏ noCopy; rename chặn trùng; merge chuyển link. Checklist §8: ĐẠT.
- M1-X2 DONE: CRUD cộng tác; eq filter dùng GIN containment giữ trang 100k <100ms. Checklist §8: ĐẠT.
- M1-X3 DONE: dry-run không ghi; import chỉ dòng đúng; hash đổi khi def đổi. Checklist §8: ĐẠT.

## Báo cáo kiểm toán milestone M1 (§9) — 13/12/2026
- Đã làm: M1-T01..T14 DONE + M1-X1/X2/X3 parity P0. Kernel: metadata→Zod/UI config,
  docstatus lifecycle + hooks, naming transactional, phân quyền 4 lớp + SQL/API list,
  audit append-only, document_link, list engine keyset/search, outbox+pg-boss,
  workflow+inbox, custom field JSONB+index, copy/rename/merge, comment/assign/share/
  tag/attachment, import dry-run, versioning metadata.
- K1 parity: CÓ toàn bộ checklist M1 sau X1-X3. THIẾU đúng lộ trình: UI shell (M2),
  nghiệp vụ kế toán/kho (M3+), object storage cho attachment (M10), auth đầy đủ (M10).
- K2 giao diện: chưa có màn hình M1; API list trả permissions từng bản ghi + can_create.
- K3 thuật toán: property permission 1500 mẫu; naming 2×50 đồng thời liên tục;
  list 100k trang <100ms (eq filter dùng GIN containment); RLS mọi bảng mới.
- Rủi ro: bảng document JSONB chung là nền kernel, module nghiệp vụ M3+ cần bảng
  chuyên biệt + test đối chiếu metadata↔cột (A2) khi dựng module; auth claims
  roles/user_permissions mới ở JWT stub; pg-boss relay theo lịch phút.
- Kết quả cuối: pnpm verify xanh 28/28, pnpm test:e2e xanh 1/1.
- Theo ADR-006: tự động sang M2 ở phiên sau, không chờ duyệt.

## Phiên M2 UI Shell — 13/12/2026
- Baseline verify xanh 28/28. ADR-007: Radix primitives cho shadcn/ui + @hookform/resolvers (phụ thuộc chuẩn của stack §2).
- Kế hoạch: M2-T01..T10, UI nối API thật M1, không mock; E2E chạy API+Postgres thật qua harness.

## Kế hoạch M2-T01
- packages/ui shell.tsx: AppShell, Sidebar thu gọn/ghim, Topbar, PageHeader, StatusDot, Empty/Error/Skeleton.
- apps/web layout dùng AppShell; trang chủ tổng quan; e2e điều hướng/thu gọn/reduced-motion.
- M2-T01 DONE: AppShell/Sidebar 232→56px, ghim nav, Topbar 48px, PageHeader/StatusDot/Empty/Error/Skeleton; e2e điều hướng/thu gọn/reduced-motion 3/3. Checklist §8 giao diện: ĐẠT (token §5, motion 160/200ms).

## Kế hoạch M2-T02
- packages/ui command.tsx: CommandPalette (cmdk+Radix Dialog), ShortcutHelp.
- apps/web palette.tsx: lệnh điều hướng/tạo mới theo NAV_GROUPS, phím ⌘K, /, ?, C, G+A, G+T; e2e.
- M2-T02 DONE: CommandPalette ⌘K (cmdk), ShortcutHelp, phím /, ?, C, G+A/G+T; e2e xanh. Checklist §8: ĐẠT.

## Kế hoạch M2-T03
- API chứng từ động (meta/list/CRUD/lifecycle/collab/link) + login/workspace; DocType kernel Task; seed mẫu dev.
- packages/ui DataList + primitives; web ListPage chip filter/Display/nhóm/keyset, nuqs giữ URL; harness E2E Postgres+API thật.
- M2-T03 DONE: DataList nhóm/chip/Display/compact/keyset, 4 trạng thái; API động + login; e2e dữ liệu thật 5/5. Checklist §8: ĐẠT.

## Kế hoạch M2-T04
- packages/ui PeekPanel trượt 220ms, Esc, focus trap; ListPage Space mở peek dữ liệu thật, Enter mở trang.
- M2-T04 DONE: PeekPanel 220ms/Esc/focus trap; e2e Space/Esc/Enter 6/6. Checklist §8: ĐẠT.

## Kế hoạch M2-T05
- packages/ui DocForm từ metadata (controls theo fieldtype, dependsOn, khóa docstatus/allowOnSubmit).
- Web trang chứng từ 2 cột + stepper vòng đời + autosave nháp; e2e tạo bản ghi từ metadata.
- M2-T05 DONE: DocForm metadata, trang chứng từ 2 cột/stepper/autosave; e2e tạo+ghi sổ khóa trường 7/7. Checklist §8: ĐẠT.

## Kế hoạch M2-T06
- ChildGrid sửa tại chỗ/Tab/Enter/dán TSV/ảo hóa >100 dòng; server tính amount dòng + tổng cột (decimal.js, P1/P3).
- E2E dán 200 dòng, điều hướng bàn phím, tổng cột từ server.
- M2-T06 DONE: ChildGrid dán TSV 200 dòng/ảo hóa/Enter thêm dòng; tổng cột server 400000 khớp; e2e xanh. Checklist §8: ĐẠT.

## Kế hoạch M2-T07
- LinkField autocomplete có quyền (API /api/link), ConfirmDialog, ActionBar theo permissions+docstatus từ API.
- E2E: chọn Công ty từ gợi ý; Stock User không thấy Tạo mới/Ghi sổ.
- M2-T07 DONE: Link autocomplete có quyền, ConfirmDialog, ActionBar theo permissions; e2e vai trò Stock User xanh. Checklist §8: ĐẠT.

## Kế hoạch M2-T08
- TimelinePanel: audit diff, bình luận, đính kèm metadata; API timeline truy vấn tuần tự một client.
- E2E bình luận + đính kèm + hiện diff audit.
- M2-T08 DONE: Timeline audit/bình luận/đính kèm; e2e xanh; bỏ .next/types khỏi tsconfig hết race verify. Checklist §8: ĐẠT.

## Kế hoạch M2-T09
- Shell: workspace tenant thật, chọn Công ty/Chi nhánh (localStorage + URL), đăng xuất; danh sách lọc theo công ty đã chọn.
- E2E đăng nhập, đổi site/công ty, dữ liệu đổi theo.
- M2-T09 DONE: Auth UI + workspace/company/site switcher, lọc dữ liệu theo lựa chọn; e2e xanh. Checklist §8: ĐẠT.

## Kế hoạch M2-T10 + kiểm toán §9
- Design audit 3 màn (danh sách/chứng từ/bảng lệnh) ảnh Playwright docs/screens/, soi §5/§8.
- Parity: saved views, bulk actions, kanban/calendar (P1), print preview, dark mode (P2) — làm hết trong phạm vi.
- M2-T10 DONE: saved views (localStorage), bulk ghi sổ + xuất CSV, kanban/calendar, print preview, dark mode; ảnh docs/screens/ 3 màn.
- Sửa sau audit ảnh: active nav Trang chủ sai khi ở /app/task; tiền hiển thị 1.500.000 vi-VN; nhãn audit tiếng Việt; cột tiêu đề rộng hơn.
- Sửa hạ tầng test: turbo test:e2e dependsOn build (trước chạy bản build cũ gây fail giả), workers=1 ổn định.
- Verify 28/28, e2e 13/13 (dữ liệu thật Postgres+API, không mock).

## Kiểm toán §9 M2 (parity CÓ/THIẾU)
- CÓ: AppShell/Sidebar thu gọn+ghim/Topbar; ⌘K + phím tắt §5; DataList nhóm/chip/Display/compact/keyset/chọn nhiều; PeekPanel; DocForm metadata + dependsOn + khóa docstatus; ChildGrid dán Excel/ảo hóa/tổng server; Link autocomplete có quyền; ActionBar theo permissions; Timeline/bình luận/đính kèm metadata; Auth + workspace/company/site; saved views; bulk actions; kanban; calendar (danh sách theo hạn); print preview; dark mode.
- THIẾU/giới hạn (không chặn M3): saved views lưu localStorage chưa đồng bộ server (M9-T02 report builder); bulk ghi sổ tuần tự phía client, chưa có API bulk; calendar chưa lưới tháng; print preview cơ bản chưa mẫu in (M9); đính kèm mới metadata, object storage ở M10; DocType ngoài Task (Khách hàng/Mặt hàng/Tài sản/Kế toán) hiện ErrorState chờ module M3+.
- Tự soi sơ sài còn lại: cột Công ty/Chi nhánh trong list vẫn cắt chữ khi hẹp; toast đăng nhập che góc phải dưới trong ảnh; nút chọn file native tiếng Anh; chưa có avatar/inbox thật (Hộp thư việc chờ workflow UI sâu hơn).
- Rủi ro: verify turbo race đã giảm (typecheck dependsOn build) nhưng vẫn nên theo dõi; e2e phụ thuộc embedded PG + /tmp sạch.
- M2 HOÀN THÀNH. Phiên sau tự chạy M3 (Kế toán) theo ADR-006.

## Phiên M3 Kế toán nền — 13/12/2026
- Baseline pnpm verify xanh 28/28 tại 5e829e5. ADR-008: bảng chuyên biệt kế toán (A2), JE là document JSONB + child lines, hook ghi GL cùng transaction.
- Kế hoạch: M3-T01..T09, kiểm toán parity §9 (opening/multi-currency/finance book/budget/period closing).

## Kế hoạch M3-T01
- migration 0013: currency, fiscal_year (exclusion constraint daterange theo tenant+company), exchange_rate, company.default_currency; RLS mọi bảng.
- db/accounting-master.ts CRUD + getExchangeRate (gần nhất ≤ ngày, nghịch đảo); schema Drizzle accounting.ts; API /api/accounting/{currencies,fiscal-years,exchange-rates,companies}.
- Test: CRUD, kỳ chồng lấp bị DB chặn, tỷ giá gần nhất/nghịch đảo, RLS chéo tenant.
- M3-T01 DONE: currency/fiscal_year(exclusion)/exchange_rate + company.default_currency, CRUD API kế toán, tỷ giá gần nhất/nghịch đảo Decimal. Test 4/4, verify 28/28. Checklist §8: ĐẠT (RLS chéo tenant, envelope, quyền ghi Accountant/System Manager).

## Kế hoạch M3-T02
- migration 0014: account (ltree path, root_type, account_type, is_group, currency), company default accounts (receivable/payable/round_off/retained_earnings/temporary_opening), RLS.
- db/accounts.ts: createAccount/moveAccount/deleteAccount (chặn khi có GL — kiểm bảng gl_entry nếu tồn tại, con), listAccounts cây, applyChartTemplate mẫu cấu hình + đặt default.
- API /api/accounting/accounts (GET cây, POST, POST :id/move, DELETE, POST template). Seed dev: COA cho 2 company + VND/USD + fiscal year.
- Test: thêm/di chuyển nhánh giữ ltree, xóa tài khoản có con bị chặn, template đặt Round Off mặc định, RLS.
- M3-T02 DONE: account ltree, move nhánh cập nhật path cây con, xóa chặn khi có con/GL, template COA + default accounts, API accounts, seed COA dev. Test 3/3, verify 28/28. Checklist §8: ĐẠT.

## Kế hoạch M3-T03
- migration 0015: gl_entry partition theo năm posting_date (+default), CHECK I2, trigger bất biến I4, deferred constraint trigger cân bằng I1 trên từng partition, gl_entry_status + view is_cancelled, RLS.
- schema Drizzle glEntry/glEntryStatus. Test property fast-check 1000 voucher cân qua SQL trực tiếp; lệch → lỗi tại commit; UPDATE/DELETE bị chặn; debit+credit cùng >0 bị CHECK chặn.
- M3-T03 DONE: gl_entry partition năm 2020-2035+default, CHECK I2, trigger append-only I4, deferred constraint cân bằng I1 từng partition, gl_entry_status/view. Property 1000 voucher cân, lệch UNBALANCED tại commit, UPDATE/DELETE bị chặn. Test 5/5, verify 28/28. Checklist §8: ĐẠT.

## Kế hoạch M3-T04
- db/gl.ts: postGL(client, tenant, voucher, entries) Decimal, round-off ≤0.01 vào tài khoản Round Off company, >0.01 UNBALANCED, chặn tài khoản nhóm/disabled; reverseGL tạo entry đảo + gl_entry_status; listGLEntries.
- Test: post cân, hủy tổng về 0 + is_cancelled view, chênh 0.01 round-off, 0.02 UNBALANCED rollback, tài khoản nhóm bị chặn.
- M3-T04 DONE: postGL Decimal, chặn tài khoản tổng hợp/khác công ty, round-off ≤0.01, >0.01 UNBALANCED rollback, reverseGL đảo + cancelled view. Test 3/3, verify 28/28. Checklist §8: ĐẠT.

## Kế hoạch M3-T05
- migration 0016: period_lock (tenant,company,lock_date), account_balance (tenant,company,account,period YYYY-MM, debit, credit) + RLS; trigger chặn ghi GL vào kỳ khóa (I3) ở DB.
- db/period.ts: lockPeriod/unlockPeriod/isPeriodLocked, registerGLPostHooks (beforePost PERIOD_CLOSED, afterPost UPSERT projection cùng transaction), rebuildAccountBalance + reconcileBalances.
- Test: ghi kỳ khóa PERIOD_CLOSED (cả postGL và SQL trực tiếp), projection = tổng GL đối soát, đảo cập nhật projection.
- M3-T05 DONE: period_lock + trigger I3 chặn SQL trực tiếp, account_balance projection UPSERT cùng transaction qua GL hooks, reconcile/rebuild. Test 3/3, verify 28/28. Checklist §8: ĐẠT.

## Kế hoạch M3-T06
- meta doctypes-accounting.ts: Journal Entry (submittable, JE-{YYYY}-{#####}) + Journal Entry Account child; accountingDoctypes vào registry API.
- db/journal.ts: registerJournalEntryHooks — validate công ty/dòng, server tính total_debit/credit, onSubmit postGL, onCancel reverseGL cùng transaction; đối chiếu metadata↔gl_entry (A2).
- API: link Account/Currency, childrenTotals debit/credit. Test: submit sinh GL đúng, cancel đảo, lệch >0.01 không submit, sửa sau ghi sổ bị chặn.
- M3-T06 DONE: Journal Entry DocType + controller (submit postGL, cancel reverseGL cùng transaction, server tính tổng, đa tiền tệ quy đổi Decimal), registry API + link Account/Currency, test A2 metadata↔cột. Test 4/4, verify 28/28. Checklist §8: ĐẠT. Lưu ý: hủy JE dùng posting_date gốc; kỳ đã khóa thì phải mở khóa mới hủy được.

## Kế hoạch M3-T07
- migration 0017: cost_center (ltree theo company), accounting_dimension (định nghĩa chiều động), FK gl_entry.cost_center_id, RLS.
- db/dimensions.ts: CRUD cost center/dimension, resolveCostCenter; journal phân giải cost_center (mã/tên) → id, kiểm tra dimension key đã định nghĩa.
- API /api/accounting/cost-centers + dimensions; link Cost Center. Test: JE gắn cost center + dimension, GL lưu đúng, lọc theo dimension.
- M3-T07 DONE: cost_center ltree + accounting_dimension động, JE phân giải cost_center và chặn dimension chưa định nghĩa, API + link + seed. Test 3/3, verify 28/28. Checklist §8: ĐẠT.

## Kế hoạch M3-T08
- db/reports.ts: generalLedger (lọc company/khoảng ngày/tài khoản/cost center/dimension/party, số dư lũy kế theo tài khoản), trialBalance (đầu kỳ/phát sinh/cuối kỳ từ projection, đối chiếu tổng GL).
- API GET /api/accounting/reports/general-ledger|trial-balance. Test: TB tổng Nợ=tổng Có, GL khớp projection, lọc dimension/cost center.
- M3-T08 DONE: generalLedger (lũy kế server, lọc account/cost center/dimension/party) + trialBalance từ projection đối chiếu GL (glCheck). TB theo kỳ tháng của projection. Test 2/2, verify 28/28. Checklist §8: ĐẠT.

## Kế hoạch M3-T09
- Nav nhóm Kế toán: Bút toán (DocForm/ChildGrid động), Sơ đồ tài khoản, Sổ cái, Cân đối phát sinh; slug journal-entry.
- features/accounting: coa-page (cây thụt lề, thêm tài khoản, áp template), reports-page (GL/TB, chọn công ty/kỳ, 4 trạng thái, tiền vi-VN hiển thị từ chuỗi server).
- E2E: kế toán tạo JE → ghi sổ → xem GL → hủy → TB cân.
- M3-T09 DONE: nav Kế toán (Bút toán/COA/Sổ cái/Cân đối), COA tree + thêm tài khoản + áp mẫu, GL/TB 4 trạng thái tiền vi-VN từ chuỗi server, ReportTable trong packages/ui (0 raw input/button/table), slug journal-entry, sửa lỗi tạo chứng từ không gửi dòng con (API+UI). E2E accounting xanh (tạo JE→ghi sổ→GL→TB khớp→hủy→TB khớp), verify 28/28, e2e 14/14. Checklist §8: ĐẠT.
- Môi trường: sau restart VM pnpm mất (cài lại ~/.local/bin, PATH cần export) và quyền embedded PG mất (chạy scripts/fix-pg-perms.sh).

## Kiểm toán M3 (§9) — parity ERPNext
- Opening entry: CÓ MỘT PHẦN (voucher_type + is_opening + TK 4990), chưa test đầu-cuối → M3-X1 (P1).
- Multi-currency JE: CÓ MỘT PHẦN (quy đổi + lưu nguyên tệ; chênh lệch tỷ giá thuộc M5-T05), chưa test → M3-X1.
- Finance book: CÓ MỘT PHẦN (cột + trường JE; báo cáo chưa lọc) → M3-X2 (P1).
- Budget: THIẾU → M3-X3 (P2, làm theo ADR-006).
- Period closing voucher: THIẾU → M3-X4 (P1).
- K2 màn hình chính: JE dùng lưới mã tài khoản gõ tay (sơ sài) → M3-X5; COA chưa sửa/di chuyển trên UI (API có move) ghi nhận giới hạn; GL chưa lọc tài khoản trên UI (API có); TB theo kỳ tháng.
- K3 property: GL invariant 1000 voucher seed 42 đã có (gl.test.ts), projection=reconcile, TB=GL.
- M3-X1/X2 DONE: Opening Entry is_opening + 4990, JE đa tiền tệ 100 USD×26.000=2.600.000 lưu nguyên tệ (GLEntryRecord bổ sung account currency/finance book), GL lọc finance_book + API. Test parity 3/3, verify 28/28.
- M3-X3/X4 DONE: budget (migration 0018, RLS) + variance từ GL (3tr/4tr=75%); closePeriod kết chuyển Income/Expense về 4210 (lãi 7tr), khóa kỳ, idempotent PCV-<abbr>-<date>; API budgets/budget-variance/close-period. Test 2/2, verify 28/28.
- Lưu ý vận hành: `pnpm verify | tail` nuốt mã lỗi — luôn kiểm tra exit code thật; /tmp tmpfs 512M đầy bởi thư mục embedded PG sót sau khi tiến trình bị giết → dọn /tmp/hass-pg-* khi test DB lỗi hàng loạt.
- M3-X5 DONE: JE account/cost_center là Link, ChildGrid renderCell + LinkField autocomplete trong lưới; E2E chọn từ gợi ý. Verify 28/28, e2e 14/14. Giới hạn: gợi ý Account chưa lọc theo công ty của chứng từ (giá trị là mã, ghi sổ phân giải theo công ty nên đúng nghiệp vụ; trùng nhãn giữa các công ty).

## Báo cáo kết thúc M3 (§9)
- Task: M3-T01..T09 DONE, M3-X1..X5 DONE, không BLOCKED.
- Parity: opening entry CÓ; multi-currency JE CÓ (chênh lệch tỷ giá M5); finance book CÓ (lọc GL; TB projection chưa tách sổ); budget CÓ; period closing voucher CÓ.
- Kiểm chứng số: property 1000 voucher cân; round-off 0.01/UNBALANCED 0.02; PERIOD_CLOSED chặn cả SQL trực tiếp; TB đầu/phát sinh/cuối cân, glCheck khớp; closing lãi 7.000.000 về 4210; budget 3tr/4tr=75%; JE đa tệ 100 USD=2.600.000.
- Giới hạn trung thực: hủy JE vào kỳ khóa phải mở khóa trước; TB theo kỳ tháng; COA UI chưa sửa/di chuyển (API có); GL UI chưa lọc tài khoản/dimension (API có); gợi ý Account chưa lọc công ty; chưa có báo cáo lãi lỗ/bảng cân đối (M9).
- Phiên sau: M4 theo ADR-006.

## Phiên M4 Thuế, hóa đơn bán/mua — 13/12/2026
- Baseline pnpm verify xanh 28/28 tại 7b14673. ADR-009: master data M4 bảng chuyên biệt + RLS;
  hóa đơn là document JSONB + child (items/taxes), controller tính totals bằng tax engine core, ghi GL cùng transaction.
- Kế hoạch: M4-T01..T09 + kiểm toán parity §9.

## Kế hoạch M4-T01
- packages/core/src/tax.ts thuần Decimal: 4 charge_type, inclusive, add/deduct, chiết khấu dòng/tổng phân bổ, phân bổ thuế theo dòng hàng.
- Test T-TAX-1 (289.83), T-TAX-2 inclusive, property độc lập thứ tự + Σ phân bổ = tổng thuế.
- M4-T01 DONE: tax engine Decimal 4 charge_type/inclusive/add-deduct/chiết khấu/phân bổ; T-TAX-1=289.83, T-TAX-2 net100/tax10, property 500 mẫu độc lập thứ tự + Σ phân bổ khớp. Checklist §8: ĐẠT.

## Kế hoạch M4-T02
- migration 0019: tax_template + tax_template_row, item_tax, withholding_category, RLS.
- db/tax-templates.ts: CRUD template, applyTaxTemplate (sinh dòng thuế + calculateTaxes), item tax, withholding.
- API /api/tax/templates, /api/tax/apply, /api/tax/item-taxes, /api/tax/withholding. Test chọn template tự điền dòng thuế.
- M4-T02 DONE: tax_template/row + item_tax + withholding RLS, applyTaxTemplate tự điền dòng thuế tính 289.83, API /api/tax/*. Checklist §8: ĐẠT.

## Kế hoạch M4-T03
- migration 0020: uom, uom_conversion, item_group (ltree), item, price_list, item_price + RLS.
- db/items.ts CRUD + convertQty (trực tiếp/nghịch đảo) + getItemPrice theo ngày hiệu lực; API /api/catalog/*.
- Test chuyển đổi chính xác Decimal, giá theo price list + valid_from/upto, RLS.
- M4-T03 DONE: uom/conversion (2.5 Thùng=60 Cái, nghịch đảo 2.5), item_group ltree, item, price_list/item_price hiệu lực theo ngày (5000→5500), API /api/catalog/*. Checklist §8: ĐẠT.

## Kế hoạch M4-T04
- migration 0021: customer, supplier, address, contact (party_type/party_name) + RLS.
- db/parties.ts CRUD + credit limit khách hàng; API /api/parties/*. Test CRUD + RLS + địa chỉ/liên hệ theo đối tác.
- M4-T04 DONE: customer (credit limit 500tr)/supplier/address/contact + RLS, API /api/parties/*. Checklist §8: ĐẠT.

## Kế hoạch M4-T05
- meta doctypes-invoice.ts: Sales Invoice + Item/Taxes child; migration 0022 default income/expense/tax account.
- db/invoice.ts controller dùng chung: tính totals bằng tax engine, điền tax rows từ template, submit GL Dr Receivable/Cr Income/Cr Tax, cancel đảo, outstanding.
- Test T-TAX-1 qua hóa đơn: GL 289.83 cân, party khách hàng; template tự điền; cancel về 0.
- M4-T05 DONE: Sales Invoice controller, template tự điền dòng thuế, GL Dr131/Cr511/Cr333=289.83 cân, party khách hàng, outstanding, cancel đảo về 0. Checklist §8: ĐẠT.

## Kế hoạch M4-T06
- Purchase Invoice dùng controller chung invoice.ts (Dr Expense/Stock + Dr Tax đầu vào / Cr Payable).
- Test: mua 10×100.000 + VAT 10% → GL Dr1560 1.000.000, Dr3330 100.000, Cr3310 1.100.000, party Supplier, cancel đảo.
- M4-T06 DONE: Purchase Invoice GL Dr1560 1.000.000 + Dr3330 100.000 / Cr3310 1.100.000, party Supplier, cancel đảo. Checklist §8: ĐẠT.

## Kế hoạch M4-T07
- Credit/Debit note: createReturnInvoice sao chép hóa đơn gốc, qty âm, is_return, return_against; submit GL đảo chiều tự nhiên theo dấu, giảm outstanding hóa đơn gốc; cancel khôi phục.
- Test: bán 1.100.000, trả hàng -1.100.000, outstanding gốc về 0, GL tổng hai chứng từ = 0.
- M4-T07 DONE: credit note -1.100.000 đảo GL, outstanding gốc 1.100.000→0, hủy credit note khôi phục 1.100.000, API /api/invoices/return. Checklist §8: ĐẠT.

## Kế hoạch M4-T08
- core/pricing.ts thuần deterministic: lọc rule áp dụng (item/group/customer/price list/qty/ngày), sắp priority→độ cụ thể→tên, một rule thắng, explain từng ứng viên.
- migration 0023 pricing_rule + db/pricing.ts + API /api/pricing/*. Test ưu tiên/xung đột/explain.
- M4-T08 DONE: pricing deterministic priority→cụ thể→tên, explain thắng/thua/không khớp, đảo thứ tự kết quả không đổi, API /api/pricing/*. Checklist §8: ĐẠT.

## Kế hoạch M4-T09
- Slug/nav Hóa đơn bán/mua; link Customer/Supplier/Item/UOM; seed khách/NCC/hàng/mẫu thuế VAT 10%.
- Panel tổng hóa đơn tính ở server (/api/invoices/calculate) hiển thị net/thuế/grand, frontend không tính tiền (P1).
- E2E: tạo hóa đơn bán nhiều dòng, xem thuế server, ghi sổ, outstanding hiện.
- M4-T09 DONE: UI hóa đơn bán/mua §5 (nav, slug, link khách/NCC/hàng/UOM, panel tổng server tính P1, seed VAT 10%), E2E 15/15 (hóa đơn 2 dòng 250.000+25.000=275.000 ghi sổ, outstanding 275.000). Sửa ChildGrid addRow áp default field. Checklist §8: ĐẠT.

## Kiểm toán §9 M4 (2026-12-13)
- K1 parity: payment terms THIẾU (chỉ có due_date) → M4-X1 P1 làm ngay; discount line/total CÓ (engine + field + GL theo net); deferred revenue THIẾU → M4-X4 P2; dunning THIẾU → M4-X5 P2; e-invoice hook THIẾU → M4-X2 P1 (outbox event, tích hợp nhà cung cấp ở M10-T06). Thêm: chặn vượt credit limit THIẾU → gộp M4-X2; tự lấy giá/pricing rule vào dòng hóa đơn THIẾU → M4-X3 P1.
- K2 giao diện: form hóa đơn đủ §5 (lifecycle strip, grid dòng hàng/thuế, panel tổng server, nav Bán/Mua); điểm sơ sài: Select trong grid hiển thị textbox trống khi chưa chọn (đã sửa default khi thêm dòng), chưa có màn hình danh mục khách/hàng riêng (link autocomplete đủ dùng), panel tổng chưa hiện lịch thanh toán (X1 bổ sung dữ liệu).
- K3 property: nâng tax property lên 1000 mẫu trong đợt X.
- M4-X1 DONE: payment terms template + lịch 330.000/770.000, chặn tổng ≠100%, API /api/payment-terms, property thuế 1000 mẫu (K3).
- M4-X2 DONE: e-invoice hook outbox invoice.submitted/cancelled cùng transaction; chặn vượt credit limit (dư nợ 600k + 500k > 1.000k bị chặn); tách invoice-return.ts giữ file ≤300 dòng.
- M4-X3 DONE: rate trống tự lấy Item Price 5.000 + Pricing Rule -10% = 4.500, grand 9.000; tách invoice-pricing.ts.

## Báo cáo kết thúc M4 (2026-12-13) — DỪNG phiên theo chỉ thị, phiên sau tự chạy M5 (ADR-006)
- Đã làm: M4-T01..T09 + kiểm toán §9 (M4-X1 payment terms, M4-X2 e-invoice hook + credit limit, M4-X3 tự lấy giá/pricing rule). M4-X4 deferred revenue, M4-X5 dunning = P2 chờ người quyết định.
- Verify: pnpm verify exit 0, 28/28 tasks; pnpm test:e2e 15/15 (thêm invoice.spec). Ảnh docs/screens/04-hoa-don-ban.png.
- Số liệu kiểm chứng: T-TAX-1 grand 289.83 (cumulative 275.55/289.33/289.83), T-TAX-2 net 100/thuế 10/tổng 110, property 1000 mẫu độc lập thứ tự + phân bổ khớp; Sales GL Dr1310/Cr5110/Cr3330 = 289.83; Purchase Dr1560 1.000.000 + Dr3330 100.000 / Cr3310 1.100.000; credit note -1.100.000 outstanding gốc về 0; payment schedule 330.000+770.000; pricing 5.000-10%=4.500; E2E hóa đơn 250.000+25.000=275.000.
- Parity: payment terms CÓ (X1), discount line/total CÓ, e-invoice hook CÓ dạng outbox event (nhà cung cấp HĐĐT M10-T06), deferred revenue THIẾU P2, dunning THIẾU P2.
- Rủi ro/giới hạn: outstanding còn là field trên hóa đơn (M5-T01 payment ledger sẽ thay); grid dòng hàng cuộn ngang khi nhiều cột; totals trong form hiển thị số thô chưa format; chưa có màn danh mục khách/hàng riêng; withholding mới cấu hình, chưa khấu trừ vào GL; thuế theo item tax chưa tự áp vào dòng thuế.
- Câu hỏi mở (P10, không chặn): deferred revenue/dunning có làm ở M9 không; nhà cung cấp HĐĐT chọn ở M10.
- Task tiếp theo: M5-T01 payment_ledger_entry + outstanding.

## Phiên M5 Thanh toán — 13/12/2026
- Baseline pnpm verify exit 0, 28/28 tại aa46e0f. ADR-010: quy ước dấu payment ledger.
- Kế hoạch: M5-T01..T08 + kiểm toán §9, dừng sau M5 (không sang M6).

## Kế hoạch M5-T01
- migration 0025 payment_ledger_entry append-only (trigger chặn UPDATE/DELETE) + RLS + backfill hóa đơn đã ghi sổ.
- db/payment-ledger.ts: post/outstanding/list/reverse theo voucher/refresh projection outstanding+status trên hóa đơn.
- invoice.ts: submit ghi ledger (+grand; return ghi grand âm vào hóa đơn gốc), cancel ghi đảo, chặn hủy khi còn phân bổ/credit note; credit limit đọc ledger.
- Test: outstanding = Σ ledger, UPDATE/DELETE bị chặn, RLS chéo tenant, credit note giảm/khôi phục, cancel về 0.
- M5-T01 DONE: payment_ledger_entry append-only+RLS+backfill, outstanding=Σ ledger, field hóa đơn là bản chiếu refresh, credit note/cancel ghi đảo, chặn hủy khi còn phân bổ/return, credit limit đọc ledger. Test 3/3, verify exit 0 28/28. Checklist §8: ĐẠT.

## Kế hoạch M5-T02
- core/allocation.ts thuần Decimal: allocatePayment sắp due_date→posting_date→voucher, trừ lần lượt, dư = unallocated.
- validateAllocations cho phân bổ tay: không vượt outstanding từng hóa đơn, tổng không vượt tiền thu/chi.
- Test T-PAY-1 (100/200, thu 250 → 100+150 còn 50), dư tạm ứng, property fast-check ≥500 mẫu.
- M5-T02 DONE: allocatePayment due_date→posting_date, T-PAY-1 100+150 còn 50, dư unallocated, property 500 mẫu Σ≤tiền thu/không vượt outstanding/bảo toàn. Verify exit 0 28/28. Checklist §8: ĐẠT (core thuần, Decimal).

## Kế hoạch M5-T03
- meta doctypes-payment.ts: Payment Entry (Receive/Pay/Internal Transfer) + Payment Entry Reference child.
- db/payment.ts controller: khóa hóa đơn FOR UPDATE, phân bổ tay/tự động (core), GL + payment ledger cùng transaction, cancel đảo cả hai.
- Receive Dr Tiền/Cr Phải thu; Pay Dr Phải trả/Cr Tiền; Transfer Dr TK đến/Cr TK đi, không đụng công nợ; TK tiền/ngân hàng bắt buộc đúng loại.
- Đăng ký hooks + DocType vào API. Test T-PAY-1 qua Payment Entry, pay, transfer, chặn vượt outstanding/khác đối tác.
- M5-T03 DONE: Payment Entry Receive/Pay/Internal Transfer + reference child, GL+ledger cùng transaction, khóa hóa đơn chống đua, cancel đảo cả hai mở lại outstanding, transfer không đụng công nợ. Test 4/4, verify exit 0 28/28. Checklist §8: ĐẠT. Tách payment-queries.ts giữ file ≤300 dòng.

## Kế hoạch M5-T04
- db/payment-reconcile.ts: trạng thái phân bổ từ ledger (net), danh sách tạm ứng, reconcile/unreconcile từng phần bằng entry đảo + điều chỉnh GL tỷ giá nếu có.
- API /api/payments: outstanding, allocate-preview (server tính), unallocated, :id/reconcile, :id/unreconcile; quyền ghi Accountant/System Manager.
- Test: tạm ứng 500 → reconcile 300 → unreconcile 100 → outstanding/unallocated khớp từng bước; chặn vượt; cancel mở lại.
- M5-T04 DONE: tạm ứng/unallocated từ ledger, reconcile/unreconcile từng phần bằng entry đảo + điều chỉnh GL tỷ giá, API /api/payments (outstanding/allocate-preview/unallocated/reconcile/unreconcile). Test 500→300→200→300 khớp, verify exit 0 28/28. Checklist §8: ĐẠT.

## Kế hoạch M5-T05
- Hóa đơn ngoại tệ: field exchange_rate, tự lấy tỷ giá bảng exchange_rate khi trống, GL quy đổi tiền công ty, ledger amount nguyên tệ + amount_in_company_currency theo tỷ giá ghi sổ.
- Mẫu COA thêm 5150 Chênh lệch tỷ giá + company.exchange_gain_loss_account_id (migration 0027, backfill công ty cũ).
- Thanh toán phân bổ: chênh (tỷ giá thanh toán − tỷ giá ghi sổ) × số phân bổ vào Exchange Gain/Loss; reconcile tạm ứng cũng điều chỉnh, unreconcile đảo.
- Test số cụ thể: USD 100@26.000; thu @26.500 lãi 50.000, thu @25.500 lỗ 50.000; chi @26.500 lỗ, @25.500 lãi; tạm ứng reconcile/unreconcile.
- M5-T05 DONE: hóa đơn ngoại tệ quy đổi GL theo tỷ giá ghi sổ (tự lấy bảng tỷ giá), ledger nguyên tệ + quy đổi, 5150 Exchange Gain/Loss vào COA + mặc định company. Kiểm chứng USD100@26.000=2.600.000; thu @26.500 lãi 50.000, @25.500 lỗ 50.000; chi ngược dấu; tạm ứng reconcile/unreconcile đảo lãi. Verify exit 0 28/28. Checklist §8: ĐẠT. Tách invoice-entries.ts giữ file ≤300.

## Kế hoạch M5-T06
- db/payment-aging.ts: AR/AP aging từ payment ledger tại ngày as-of (entry posting_date ≤ as-of), bucket 0-30/31-60/61-90/90+ theo ngày quá hạn từ due_date.
- Tổng hợp theo đối tác + tiền tệ, tổng bucket khớp Σ outstanding; API GET /api/payments/aging.
- Test 4 bucket + phía AP + thanh toán một phần, tổng khớp outstanding ledger.
- M5-T06 DONE: AR/AP aging từ ledger tại as-of, bucket 0-30/31-60/61-90/90+, tổng khớp outstanding (khách 60/200/300/400=960, NCC 500), API /api/payments/aging. Verify exit 0 28/28. Checklist §8: ĐẠT.

## Kế hoạch M5-T07
- migration 0028 bank_account + bank_transaction (RLS, chống trùng sao kê theo tài khoản+ngày+số tiền+tham chiếu).
- db/bank.ts: CRUD tài khoản ngân hàng, parse CSV sao kê (dấu phẩy/chấm phẩy, ngày ISO hoặc dd/mm/yyyy, ghi có/ghi nợ), import dry-run báo lỗi từng dòng không ghi, import thật bỏ qua dòng trùng/lỗi.
- Gợi ý khớp Payment Entry theo số tiền có dấu + ngày + tham chiếu (điểm + lý do), reconcile/unreconcile giao dịch ngân hàng.
- API /api/bank/*. Test dry-run lỗi từng dòng, import, gợi ý đúng phiếu, đối soát.
- M5-T07 DONE: Bank Account/Transaction RLS, import sao kê CSV dry-run báo lỗi từng dòng (dòng 3 ngày sai, dòng 4 số tiền sai) không ghi, import thật chống trùng, gợi ý khớp điểm 100 (số tiền+tham chiếu+cùng ngày), reconcile/unreconcile. API /api/bank/*. Verify exit 0 28/28. Checklist §8: ĐẠT.

## Kế hoạch M5-T08
- Nav Thanh toán: Phiếu thu/chi (Payment Entry list/docform động), Phân bổ thanh toán, Tuổi nợ AR/AP; slug payment-entry.
- features/payments: màn phân bổ (chọn công ty/loại/đối tác/số tiền → server allocate-preview → tạo+ghi sổ Payment Entry), màn aging (bucket từ API), đủ 4 trạng thái, chỉ packages/ui, frontend không tính tiền (P1).
- Link đối tác cho Payment Entry qua API link Customer/Supplier; seed tài khoản ngân hàng mẫu.
- E2E dữ liệu thật: tạo 2 hóa đơn 100/200 (due ngày 5/10), thu 250 ở màn phân bổ, kiểm tra phân bổ 100/150 còn 50 + aging.
- M5-T08 DONE: nav Thanh toán, màn phân bổ (server allocate-preview, tạo+ghi sổ Payment Entry) + aging bucket, 4 trạng thái, 0 thẻ thô, frontend không tính tiền. E2E dữ liệu thật thu 250 cho hóa đơn 100/200 → phân bổ 100/150 còn 50, aging bucket 0-30 = 50, ảnh docs/screens/05-thanh-toan.png. Verify exit 0 28/28. Checklist §8: ĐẠT.

## Kiểm toán §9 M5 (2026-12-13)
- K1 parity: payment ledger/phân bổ tay+tự động/PE receive-pay-transfer/tạm ứng reconcile-unreconcile/chênh tỷ giá/AR-AP aging/bank account+transaction+import sao kê+gợi ý khớp/payment terms (M4-X1)/mode of payment/reference: CÓ.
- THIẾU P1: write-off + khấu trừ withholding khi thanh toán → M5-X1; Payment Request → M5-X2.
- THIẾU P2 (ghi nhận, chờ người/lộ trình): subscription/recurring, POS payment/payment gateway, dunning (M4-X5), deferred revenue (M4-X4), đánh giá lại tỷ giá cuối kỳ, tạm ứng nhân viên (party Employee), chiết khấu thanh toán sớm, in séc/mẫu in phiếu (M9), bank clearance date.
- K2 màn hình: phân bổ + aging + danh sách phiếu đúng §5 (ảnh 05); sơ sài: đối tác/mã tài khoản nhập tay chưa autocomplete → M5-X3; aging chưa drill-down từng hóa đơn (dữ liệu API có rows).
- K3 thuật toán: nâng property phân bổ 500 → 1000 mẫu ở M5-X3; invariant ledger/GL/aging đã có test số cụ thể.
- M5-X1 DONE: write-off + khấu trừ trên Payment Entry (thu 90+xóa nợ 10, chi 90+khấu trừ 10 đều hết hóa đơn 100, GL cân), TK 6421 vào COA. Verify exit 0 28/28. Checklist §8: ĐẠT.

## Kế hoạch M5-X2
- Payment Request DocType (PREQ series): công ty/đối tác/số tiền/hóa đơn tham chiếu/trạng thái.
- createPaymentFromRequest tạo Payment Entry nháp phân bổ sẵn; PE ghi sổ → yêu cầu Đã thanh toán, hủy PE → mở lại.
- API POST /api/payments/requests/:id/create-payment; nav + slug payment-request.
- M5-X2 DONE: Payment Request PREQ, tạo Payment Entry từ yêu cầu, ghi sổ → Đã thanh toán, hủy phiếu → mở lại yêu cầu. API + nav/slug. Verify exit 0 28/28. Checklist §8: ĐẠT.

## Kế hoạch M5-X3
- Màn phân bổ: đối tác + tài khoản tiền/ngân hàng dùng LinkField autocomplete có quyền thay nhập tay.
- Property phân bổ nâng 500 → 1000 mẫu (kiểm toán K3).
- E2E chọn đối tác từ gợi ý, vẫn thu 250 phân bổ 100/150.
- M5-X3 DONE: màn phân bổ autocomplete đối tác/tài khoản có quyền, property phân bổ 1000 mẫu, E2E chọn đối tác từ gợi ý xanh. Verify exit 0 28/28. Checklist §8: ĐẠT.

## Báo cáo kết thúc M5 (§9) — DỪNG phiên, không sang M6
- Đã làm: M5-T01..T08 DONE + kiểm toán §9 (M5-X1 write-off/khấu trừ, M5-X2 Payment Request, M5-X3 autocomplete + property 1000 mẫu). Không BLOCKED.
- Verify: pnpm verify exit 0, 28/28 tasks; pnpm test:e2e 16/16 (thêm payment.spec T-PAY-1 trên dữ liệu thật). Ảnh docs/screens/05-thanh-toan.png.
- Số liệu kiểm chứng: T-PAY-1 thu 250 → A 100 hết nợ, B 150 còn 50, dư thành tạm ứng; tạm ứng 500 reconcile 300/unreconcile 100 khớp từng bước; aging khách 60/200/300/400 = 960, NCC 500; USD 100@26.000 = 2.600.000, thu @26.500 lãi 50.000/@25.500 lỗ 50.000, chi ngược dấu; write-off thu 90+xóa 10, khấu trừ chi 90+10; sao kê dry-run lỗi dòng 3/4, gợi ý khớp điểm 100.
- Parity CÓ: payment ledger append-only, phân bổ tay/tự động, PE receive/pay/transfer, advance/reconcile/unreconcile, chênh tỷ giá, AR/AP aging, bank account/transaction/import/gợi ý khớp, payment terms (M4-X1), write-off, khấu trừ, payment request.
- Parity THIẾU P2: subscription/recurring, POS payment/gateway, dunning (M4-X5), deferred revenue (M4-X4), đánh giá lại tỷ giá cuối kỳ, tạm ứng nhân viên, chiết khấu thanh toán sớm, in séc/mẫu in (M9), bank clearance date.
- Rủi ro/giới hạn: outstanding theo hóa đơn (chưa theo từng đợt payment schedule); phân bổ yêu cầu cùng tiền tệ hóa đơn/thanh toán; aging as-of dựa posting_date ledger (hóa đơn hủy sau as-of vẫn tính theo ledger tại ngày đó); gợi ý ngân hàng chỉ khớp số tiền chính xác; PE form party là Data (màn phân bổ đã autocomplete); chưa có UI ngân hàng/sao kê (API có).
- Câu hỏi mở (P10, không chặn): các mục P2 trên có làm ở M9/M10 không; chính sách xóa nợ cần phê duyệt theo ngưỡng không.
- Task tiếp theo: M6-T01 (phiên sau theo ADR-006, phiên này dừng đúng chỉ thị).

## Kế hoạch M6-T01 (chặng 1 M6: T01–T03)
- Migration 0029_stock.sql: warehouse (ltree, company, name/code unique theo tenant+company, is_group, disabled),
  stock_ledger_entry §4.7 append-only (trigger chặn UPDATE/DELETE, creation_seq sequence, reverses_entry_id,
  batch_id/serial_ids), bin unique (tenant,item,warehouse), stock_layer FIFO (receipt_ledger_id, seq thứ tự),
  item.allow_negative_stock (valuation_method đã có từ 0020); RLS force + policy tenant mọi bảng mới.
- Số lượng/giá/giá trị kho dùng numeric không giới hạn precision để không cắt Decimal (khác tiền 18,4).
- db/warehouse.ts: createWarehouse/listWarehouses/getWarehouse theo mẫu accounts/items; items.ts thêm allowNegativeStock.
- Test stock-schema.test.ts (Postgres thật): cây ltree, RLS chéo tenant, SLE không sửa/xóa, bin unique, CHECK.
- M6-T01 DONE: migration 0029 (warehouse ltree ALL.KHO_CHINH, SLE append-only trigger + creation_seq,
  bin unique tenant/item/warehouse, stock_layer FIFO seq+receipt unique, item.allow_negative_stock,
  RLS force 4 bảng). Test stock-schema 4/4 (RLS chéo tenant 0 dòng + ghi chéo chặn, UPDATE/DELETE SLE chặn,
  bin/layer/warehouse constraint). Verify exit 0, 28/28 tasks, db 100 tests. Checklist §8: ĐẠT
  (UI/docstatus/đồng thời không thuộc task schema; đồng thời ở T03, property ở T02).

## Kế hoạch M6-T02
- core/valuation.ts thuần Decimal: StockState{qty,value,rate,layers}, applyStockMovement(state,movement,method)
  cho MOVING_AVERAGE + FIFO §4.7; xuất hết → value 0; qty về 0 → value 0 (hấp thụ chênh lệch);
  xuất vượt tồn → INSUFFICIENT_STOCK trừ allowNegativeStock (giá xuất = rate hiện tại/layer cuối).
- Test T-STK-1, T-STK-2, tồn âm, làm tròn lặp, property fast-check Σlayer=value, bảo toàn Σdiff.
- M6-T02 DONE: core/valuation.ts applyStockMovement thuần Decimal. T-STK-1 (xuất 5 cost 550,
  nhập 5@130 → qty20 value2300 rate115), T-STK-2 FIFO (xuất 15 cost 1600, còn 5@120=600),
  tồn âm MA/FIFO, xuất hết value 0 dù rate lặp, property 500 mẫu Σlayer=value + bảo toàn Σdiff.
  Test 7/7, verify exit 0 28/28 (core 28 tests). Checklist §8: ĐẠT (core không import db/react,
  Decimal, INSUFFICIENT_STOCK đúng mã; transaction/RLS/đồng thời thuộc T03).

## Kế hoạch M6-T03
- db/stock.ts: postStock trong transaction caller — advisory xact lock hash(tenant,item,warehouse),
  đọc bin+layers, tính bằng core valuation, ghi SLE + đồng bộ stock_layer + upsert bin cùng transaction;
  chặn kho nhóm/disabled, item không phải stock item/disabled, kho khác công ty.
- reverseStockEntry: entry đảo actual_qty ngược + reverses_entry_id, giá đảo từ entry gốc,
  chặn đảo hai lần (CONFLICT); không UPDATE/DELETE ledger.
- getBin/listStockLedger/listStockLayers đọc projection/ledger theo tenant.
- Test Postgres thật: T-STK-1 tầng DB, FIFO layers, INSUFFICIENT_STOCK + rollback, allow_negative,
  2 luồng xuất 7 từ tồn 10 → 1 thành công/1 lỗi/tồn 3, đảo chứng từ, RLS chéo tenant.
- CHẨN ĐOÁN TREO M6-T03 (13/12, phiên tiếp quản): không phải deadlock advisory lock. Test đơn lẻ cho
  thấy beforeAll treo 180s vì spawn initdb EACCES — quyền traverse thư mục tới binary embedded-postgres
  cho user postgres bị mất sau restart VM; startTestDatabase không fail-fast nên hook chờ hết timeout,
  và pnpm verify toàn bộ nhân thời gian chờ theo số file test DB → trông như treo vô hạn.
  Sửa: chạy scripts/fix-pg-perms.sh (chmod o+x đường dẫn + o+rX embedded-postgres). Sau sửa test stock
  xanh 6/6 trong 2,6s (gồm 2 luồng xuất 7 từ tồn 10 → 1 thành công/1 INSUFFICIENT_STOCK/tồn 3).
  Quy tắc chống treo: chạy fix-pg-perms.sh + dọn /tmp/hass-pg-* trước verify; bọc timeout cứng mọi lệnh.
- M6-T03 DONE: postStock advisory lock + bin/layer projection, reverseStockEntry, test 6/6,
  verify exit 0 28/28 (db 106 tests). Checklist §8: ĐẠT.

## Phiên M6 tiếp quản T04–T11 + kiểm toán §9 (13/12/2026)
- Baseline verify exit 0 (28/28, cache) tại 8c151c4. Chống treo: fix-pg-perms + dọn /tmp/hass-pg-* trước mọi verify, timeout cứng.
- Thiết kế xuyên suốt: SLE/GL append-only (P2); repost ghi correction append-only + GL chênh lệch, không sửa SLE gốc; chứng từ kho trên document kernel, controller ghi SLE+GL cùng transaction; Decimal mọi tiền/số lượng.

## Kế hoạch M6-T04
- Migration 0030: company stock/cogs/srbnb/stock-adjustment account mặc định; SLE counter/stock account; stock_repost_correction append-only; stock_repost_job (trạng thái reposting cho >500 entry bị ảnh hưởng).
- COA mẫu thêm 3311 SRBNB + 6422 điều chỉnh kho; applyChartTemplate gán mặc định kho.
- db/stock-repost.ts: postStockWithRepost (phát hiện backdated, tính lại từ đầu chuỗi theo posting_datetime/creation_seq, correction + GL chênh COGS↔Stock, kỳ khóa → ngày hiện hành), job nền processStockRepostJobs qua outbox/pg-boss pattern, list jobs cho banner UI.
- listStockLedger/reverse đọc giá trị hiệu lực (correction mới nhất). Test T-STK-3, FIFO repost, tồn âm giữa chừng rollback, property chèn ngẫu nhiên = tuần tự, job >ngưỡng.
- M6-T04 DONE: repost backdated correction append-only + GL chênh (T-STK-3 cost 500→550, COGS +50, tồn 15/1650; FIFO chênh -700; tồn âm giữa chừng rollback; property 12 mẫu chèn ngẫu nhiên khả thi = tuần tự; >500 → job reposting + worker, test ngưỡng rút gọn). GL kho làm tròn 4dp. Verify exit 0, 28/28, db 111 tests. Checklist §8: ĐẠT (transaction/append-only/Decimal/property/RLS qua correction+job; UI banner ở T11). Tách stock-gl/stock-repost-jobs giữ file ≤300 nên 7 file code.

## Kế hoạch M6-T05
- meta doctypes-stock: Stock Entry (Receipt/Issue/Transfer/Manufacture) + Stock Entry Detail; COA thêm 3311 SRBNB/6422 điều chỉnh + mặc định kho company.
- db/stock-entry.ts controller: resolve company/kho/item/TK, submit ghi SLE+GL qua postStockWithRepost cùng transaction, transfer giữ tổng giá trị (GL ròng 0), manufacture tiêu hao → thành phẩm theo tổng giá vốn, cancel đảo SLE+GL, job reposting → status banner.
- Đăng ký hooks/doctypes API + export db. Test receipt/issue/transfer/manufacture/cancel/GL cân.
- M6-T05 DONE: Stock Entry receipt/issue/transfer/manufacture + GL (nhập 10@100+10@120, xuất 5 cost 550; transfer 5 giữ tổng 1650 GL ròng 0; manufacture 10 NVL@50 → 2 TP@250; cancel đảo SLE+GL). COA 3311/6422 + mặc định kho. Giới hạn: transfer/manufacture ghi đồng bộ kể cả >500 entry vì chân nhập cần giá vốn chân xuất ngay; receipt/issue xếp job reposting. Verify exit 0, 28/28, db 115 tests. Checklist §8: ĐẠT.

## Kế hoạch M6-T06
- meta thêm Purchase Receipt (PREC) + Delivery Note (DN) dùng chung dòng hàng kho; party supplier/customer, kho mặc định, status/total.
- db/stock-receipt-delivery.ts: PR nhập Dr Stock/Cr SRBNB theo giá nhập; DN xuất Dr COGS/Cr Stock theo giá vốn thực từ ledger; cancel đảo SLE+GL; kiểm tra đối tác tồn tại.
- Đăng ký hooks API + export. Test PR/DN/cancel/GL số cụ thể.
- M6-T06 DONE: Purchase Receipt Dr Stock/Cr SRBNB (1000+1200), Delivery Note Dr COGS/Cr Stock 550 giá vốn thực, cancel DN đảo SLE+GL khôi phục tồn 20/2200, đối tác/giá thiếu bị chặn. Verify exit 0, 28/28, db 117 tests. Checklist §8: ĐẠT.

## Kế hoạch M6-T07
- Migration 0031: item.has_batch_no/has_serial_no, batch (hạn dùng), serial_no (trạng thái/kho) + RLS.
- db/stock-batch.ts: postStockDetailed — nhập lô/serial bắt buộc theo cờ item, xuất FEFO tách SLE theo lô hạn sớm nhất, serial Active mới xuất được (không xuất 2 lần), transfer cập nhật kho serial, cancel khôi phục serial; batch/serial ghi đồng bộ (không xếp job repost).
- Nối vào Stock Entry + PR/DN, meta thêm expiry_date dòng hàng, createItem thêm cờ. Test FEFO + serial.
- M6-T07 DONE: Serial & Batch FEFO (xuất 15 lấy LO-SOM hạn 2026-09 trước 10 + LO-MUON 5; lô chỉ định quá tồn chặn; serial SN-A xuất 1, xuất lại bị chặn, hủy khôi phục Active, xuất lại được; số serial lệch qty chặn). Verify exit 0, 28/28, db 119 tests (1 lượt verify đỏ do flake embedded PG child.test ECONNREFUSED, chạy lại đơn lẻ + verify xanh). Checklist §8: ĐẠT.

## Kế hoạch M6-T08
- meta Stock Reconciliation (SREC): company/ngày/kho/TK điều chỉnh, dòng qty=số đếm, basic_rate=giá tham số khi tăng.
- db/stock-reconciliation.ts: chênh = đếm - bin hiện tại; tăng nhập theo giá tham số (thiếu thì giá vốn hiện tại), giảm xuất giá vốn thực, GL đối ứng điều chỉnh kho, đếm bằng tồn không ghi entry, cancel đảo.
- Đăng ký hooks API + export. Test giảm/tăng/không đổi/cancel.
- M6-T08 DONE: Stock Reconciliation đếm 15/20 xuất điều chỉnh 5 cost 550 GL Dr6422/Cr1560; đếm 18 giá tham số 120 nhập 3/360 rate 111.67, hủy khôi phục 15/1650; đếm bằng tồn không ghi SLE/GL. Verify exit 0, 28/28, db 122 tests. Checklist §8: ĐẠT.

## Kế hoạch M6-T09
- Migration 0032 item_reorder (kho, mức đặt hàng, số lượng đặt, loại yêu cầu) + RLS.
- meta Material Request (MR) dùng chung dòng hàng; db/stock-reorder.ts: projected qty = tồn thực + MR đang mở, checkReorderLevels tạo MR nháp gom theo kho/loại khi projected < mức, idempotent (MR đang mở đã phủ thì không tạo trùng), API POST /api/stock/reorder-check + GET projected.
- Đăng ký hooks/API + export. Test tạo MR, chạy lại không trùng, projected khớp.
- M6-T09 DONE: reorder mức 10 tồn 5 → MR tự động 20, projected 5+20=25, chạy lại không tạo trùng, hủy MR projected về 5 và job tạo lại; API reorder-check/projected. Reserved=0 tới M7 (chưa SO). Verify exit 0, 28/28, db 124 tests. Checklist §8: ĐẠT.

## Kế hoạch M6-T10
- db/stock-reports.ts: Stock Balance (tồn/giá trị/rate theo item+kho tại ngày, từ SLE hiệu lực), Stock Ledger (dòng SLE hiệu lực + giá vốn), Stock Ageing (bucket 0-30/31-60/61-90/90+ từ layer FIFO/suy luận MA), tổng khớp SLE/bin.
- API GET /api/stock/reports/balance|ledger|ageing + /api/stock/bins + /api/stock/repost-jobs (banner).
- Test số cụ thể + đối soát tổng balance = Σ SLE diff = Σ bin.
- M6-T10 DONE: Stock Balance MA 15/1650 rate110 + FIFO 5/600, tổng 20/2250 khớp Σ SLE diff và bin, as-of 2026-03-01 MA 20/2200; Ledger cost xuất 550; Ageing bucket 0-30 qty15/value1800, 90+ qty5/value500 (MA suy luận FIFO, giá trị ageing theo layer). API reports/bins/repost-jobs. Verify exit 0, 28/28, db 127 tests. Checklist §8: ĐẠT.

## Kế hoạch M6-T11
- Nav Kho + slug Stock Entry/PR/DN/Reconciliation/Material Request; link Warehouse API; seed kho mẫu.
- UI Bin view (tồn/giá trị/giá vốn/projected) + Báo cáo kho (Balance/Ledger/Ageing, banner reposting) đủ 4 trạng thái, chỉ packages/ui, frontend không tính tiền.
- E2E: nhập 2 lô giá khác (10@100, 10@120), xuất 5 xem giá vốn 550, bin 15/1650/110, ảnh docs/screens/06-kho.png.
- M6-T11 DONE: UI kho nav/slug/link Warehouse/seed kho, Bin view + báo cáo Balance/Ledger/Ageing + banner reposting, 4 trạng thái. E2E nhập 10@100+10@120, xuất 5 giá vốn 550, bin SP-001 15/1.650/110, ảnh docs/screens/06-kho.png. Verify exit 0, 28/28; e2e stock 1/1. Checklist §8: ĐẠT.

## Kiểm toán §9 M6 (2026-12-13)
- K1 parity: Stock Entry/PR/DN/reconciliation/reorder/MR/serial-batch FEFO/reports/bin/repost: CÓ. THIẾU: landed cost voucher P1 → M6-X1; pick list P1 + putaway P1 → M6-X2; reservation P1 + in-transit P1 → M6-X3; quality inspection P1 → M6-X4. Làm hết P1 theo chỉ thị phiên.
- K2 giao diện: Bin/Báo cáo đúng §5 (ảnh 06, mật độ cao, badge/nav kho); sơ sài: form chứng từ kho dùng DocForm động chung (chưa panel giá vốn riêng ngoài total_amount/amount dòng), báo cáo chưa lọc item/kho trên UI (API có), chưa màn danh mục kho/lô/serial riêng.
- K3 thuật toán: nâng property valuation 500 → 1000 mẫu ở M6-X1; property repost DB giữ 12 mẫu (mỗi mẫu nhiều transaction Postgres thật).

## Kế hoạch M6-X1
- meta Landed Cost Voucher (LCV): company/ngày/PR tham chiếu/TK chi phí, dòng charges (mô tả/số tiền), phân bổ theo giá trị dòng PR.
- db/stock-landed-cost.ts + revalueReceiptEntries trong stock-repost: tăng incoming_rate hiệu lực của SLE nhập, tính lại chuỗi, correction + GL (phần còn tồn Dr Stock/Cr TK chi phí, phần đã xuất Dr COGS).
- Property valuation 1000 mẫu. Test PR 10@100 xuất 5, LCV 200 → rate 120, tồn 600, COGS +100.
- M6-X1 DONE: Landed Cost Voucher phân bổ Amount/Qty vào PR, revalue chuỗi SLE (correction append-only), phần còn tồn Dr Stock/Cr TK chi phí, phần đã xuất Dr COGS; test PR 10@100 xuất 5, LCV 200 → tồn 5/600 rate 120, COGS tổng 600, Cr 6410 200. Hủy LCV bị chặn (tạo LCV điều chỉnh). Property valuation 1000 mẫu bắt lỗi precision: Decimal precision 40, bất biến Σdiff sai số <1e-6. Verify exit 0, 28/28.

## Kế hoạch M6-X2
- migration 0033 putaway_rule (item/item_group → warehouse, priority).
- db/stock-pick-putaway.ts: suggestPutawayWarehouse (rule item trước, group sau, priority), generatePickList FEFO batch + serial Active gợi ý + kiểm tra đủ tồn khả dụng.
- API GET /api/stock/pick-list, /api/stock/putaway-suggestion; POST /api/stock/putaway-rules (role kho).
- Test: rule item thắng group; pick 15 từ LO-SOM/LO-MUON FEFO; serial gợi ý; thiếu tồn báo shortfall.
- M6-X2 DONE: pick list FEFO/serial + shortfall (đọc-only, ghi sổ vẫn ép FEFO T07), putaway rule item>group + API. Test LO-SOM 10 + LO-MUON 5, shortfall 5 khi xin 25, serial SN-A/SN-B. Verify exit 0, 28/28.

## Kế hoạch M6-X3
- migration 0034: warehouse.is_transit, stock_reservation (Active/Released/Fulfilled, RLS).
- db/stock-reservation.ts: reserve (chặn vượt khả dụng = tồn - reserved), release, fulfill, reservedQty; projected/bin trừ reserved.
- In-transit: Stock Entry Material Transfer + add_to_transit/transit_warehouse: bước 1 nguồn→kho transit (status Đang vận chuyển), bước 2 transit→đích; chặn nhập/xuất thường tại kho transit.
- API reservations POST/GET/release.
- Test: tồn 15 reserve 10, reserve thêm 6 bị chặn, projected 5; transfer transit tách tồn đích 0/transit 5 rồi nhận đích 5.
- M6-X3 DONE: stock reservation (chặn vượt khả dụng, projected/bin trừ reserved, API reserve/list/release) + in-transit hai bước (warehouse.is_transit, add_to_transit, chặn nhập/xuất/PR/DN/kiểm kê tại kho transit). Test reserve 10/15 projected 5, thêm 6 bị chặn; transit 5 tách đích 0→nhận 5/500. Verify exit 0, 28/28.

## Kế hoạch M6-X4
- migration 0035: item.inspection_required_before_purchase/delivery.
- meta Quality Inspection (QI, submittable, Accepted/Rejected) + dòng PR/DN quality_inspection.
- PR/DN submit chặn khi item yêu cầu kiểm tra mà QI thiếu/chưa ghi sổ/Rejected/khác mặt hàng.
- Test: PR bị chặn không QI, bị chặn QI Rejected, qua khi QI Accepted.
- M6-X4 DONE: Quality Inspection chặn PR/DN khi item yêu cầu kiểm tra mà QI thiếu/chưa ghi sổ/Rejected/khác mặt hàng; slug UI LCV/QI. Test PR thiếu QI + QI Rejected bị chặn không ghi tồn, QI Accepted nhập 10/1000. Verify exit 0, 28/28.

## Báo cáo kết thúc M6 Kho (2026-12-13, kiểm toán §9 K6)
### Đã làm
- M6-T04 repost backdated append-only (correction, GL chênh, job >500 + banner);
  T-STK-3: nhập lùi 10@120 sau xuất 5 → cost 500→550, GL COGS +50, tồn 15/1650 rate 110.
- M6-T05 Stock Entry receipt/issue/transfer/manufacture + GL; transfer giữ tổng giá trị.
- M6-T06 Purchase Receipt Dr Stock/Cr SRBNB, Delivery Note Dr COGS/Cr Stock giá vốn thực.
- M6-T07 Serial & Batch FEFO, serial không xuất hai lần, hủy khôi phục serial.
- M6-T08 Stock Reconciliation về số đếm; T09 reorder + Material Request idempotent
  + projected qty; T10 báo cáo Balance/Ledger/Ageing khớp SLE hiệu lực.
- M6-T11 UI kho (nav, Bin view, báo cáo, banner reposting), e2e giá vốn 550,
  bin SP-001 15/1.650/110, ảnh docs/screens/06-kho.png.
- Parity §9: landed cost voucher CÓ (X1, phân bổ Amount/Qty + revalue),
  pick list CÓ (X2 FEFO/serial + shortfall), putaway CÓ (X2 rule item>group),
  reservation CÓ (X3, projected trừ reserved), in-transit CÓ (X3 hai bước),
  quality inspection CÓ (X4, chặn PR/DN khi QI chưa Accepted).
- K3 property valuation 1000 mẫu: bắt lỗi precision, Decimal precision 40,
  bất biến Σdiff sai số <1e-6; property repost DB 12 mẫu (transaction thật).
- Verify cuối: pnpm verify exit 0, 28/28 tasks; pnpm test:e2e exit 0, 17/17.
### Chưa làm / giới hạn trung thực
- Transfer/manufacture và batch/serial ghi đồng bộ kể cả khi repost >500 entry
  (cần giá vốn chân xuất/trạng thái serial ngay); receipt/issue thường xếp job.
- Hủy Landed Cost Voucher bị chặn: dùng LCV điều chỉnh thay thế.
- Pick list là gợi ý đọc-only, chưa phải chứng từ Pick List có vòng đời riêng;
  putaway chưa tự áp vào dòng PR khi nhập.
- Ageing Moving Average suy luận layer FIFO: tổng layer có thể lệch bin value.
- UI: form kho dùng DocForm động chung, báo cáo chưa lọc item/kho trên UI
  (API có), chưa màn danh mục kho/lô/serial riêng; nav chưa có LCV/QI
  (đã có slug truy cập trực tiếp).
- Material Request chưa nối chuỗi PO/PR fulfillment (M7); reservation chưa
  tự gắn từ Sales Order (M7) và chưa chặn xuất vượt khả dụng ở DN.
### Rủi ro
- Repost chuỗi dài đồng bộ có thể chậm; job >500 cần worker chạy nền thật
  ở tầng vận hành (hiện processStockRepostJobs gọi thủ công/API chưa có cron).
- Giá trị SLE numeric không giới hạn precision: hiển thị/GL làm tròn 4dp,
  chênh dưới ngưỡng bị bỏ qua để tránh dòng GL 0.
### Quyết định cần người
- Ưu tiên M7: chuỗi bán/mua nối DN/PR + reservation tự động từ SO hay
  hoàn thiện UI kho (màn kho/lô/serial, lọc báo cáo) trước.
- Có cần cron worker repost + thông báo khi job failed ở M7/M10 không.

## Phiên M7 Mua/Bán + mapping — 13/12/2026
- Baseline verify xanh 28/28 (cache) trước M7. ADR-006: tự chạy hết, không báo lắt nhắt.
- Quyết định kiến trúc phiên (P10): tiến độ mapping cập nhật tập trung trong lifecycle
  transition (links.ts) để không ghi đè hook controller DN/SI/PR/PI đã đăng ký;
  dòng đích giữ source_* + root sales/purchase_order_line_id để SO→DN→SI cập nhật
  cả per_delivered lẫn per_billed của SO. Allowance cấu hình theo tenant (bảng
  trading_setting, mặc định 0%). POS/CRM/dropship từ chỉ thị phiên đưa vào kiểm toán
  parity M7-Xn (TASKS.md là acceptance gốc T01-T08).

## Kế hoạch M7-T01
- core/mapping.ts thuần Decimal: percentProcessed, remainingQty, assertWithinAllowance
  + property fast-check 1000 mẫu (đơn điệu, chặn vượt, còn lại không âm khi allowance 0).
- migration 0036 trading_setting (allowance giao/bill/nhận + credit_limit_action) + RLS.
- db/links.ts: PROGRESS_RULES, processedQty theo dòng nguồn/root, refreshDocumentLinks,
  updateSourceProgress (per_* + status + delivered/billed/received_qty từng dòng),
  assertMappingAllowance khi submit; lifecycle gọi trong transition cùng transaction.
- Test DB mapping.test.ts: SO giả lập bằng document SQL thật, DN 40% → per_delivered 40,
  SI qua DN cập nhật per_billed SO, vượt allowance chặn, cancel cập nhật ngược.
- M7-T01 DONE: core mapping thuần (percent/remaining/allowance, property 1000 mẫu),
  migration 0036 trading_setting+RLS+index source_line, links.ts PROGRESS_RULES/
  processedQty/refreshDocumentLinks/updateSourceProgress/assertMappingAllowance,
  lifecycle transition gọi allowance trước ghi sổ + sync progress sau submit/cancel
  cùng transaction. Test: DN 40/100 per_delivered 40, SI qua DN per_billed SO 40 +
  DN 100, vượt allowance chặn/10% qua tới 110, cancel cập nhật ngược. Tự sửa:
  refresh link chỉ xóa link mapping (from_line_id) giữ link thủ công M1-T10.
  Verify exit 0, 28/28. Checklist §8: ĐẠT (Decimal, transaction, RLS setting,
  property; UI ở T07).

## Kế hoạch M7-T02
- meta/doctypes-trading.ts: Trading Item + Quotation/Sales Order (+RFQ/SQ/PO khai
  báo sẵn cho T04), source fields trên Stock Entry Detail + Sales Invoice Item.
- db/mapping.ts: mapDocument(source→target) theo bảng ánh xạ, qty còn lại,
  root order line, tạo nháp + children + link; db/trading.ts hooks Quotation/SO
  (tổng server, status, reservation tự động khi SO submit nếu có kho, release khi hủy).
- API POST /api/map/:sourceId/:targetDoctype + đăng ký hooks/doctypes app.
- Test: Quotation 100 → SO map qty còn lại sau SO1 60 → còn 40, per_ordered,
  SO submit reserve tồn, hủy release.
- M7-T02 DONE: meta trading (Trading Item/Quotation/SO/RFQ/RFQ Supplier/SQ/PO,
  source refs trên dòng kho/hóa đơn, per_billed DN/PR); db/mapping.ts mapDocument
  (bảng ánh xạ 13 cặp, qty còn lại/full, root order line, copy taxes, link);
  db/trading.ts hooks (tổng tax engine server, status, reservation tự động SO
  min(qty,khả dụng) không chặn đơn, release khi hủy); API /api/map, targets,
  trading/settings, documents/:id/links. Test: QTN 100@1000+VAT=110000, SO map 60
  per_ordered 60 reserve 50/60, map tiếp còn 40, hủy SO release + per về 0.
  Verify exit 0, 28/28. Checklist §8: ĐẠT.

## Kế hoạch M7-T03
- Nối chuỗi SO→DN→SI: DN submit fulfill reservation theo qty giao (trừ dần),
  DN cancel khôi phục reservation nếu SO còn ghi sổ; dropship DN không xuất kho
  (chỉ dòng delivered_by_supplier, GL COGS theo giá mua giao thẳng nếu có basic_rate
  đối ứng SRBNB — ghi rõ), SI từ DN/SO cập nhật per_billed.
- Test chuỗi: SO 100, DN giao 40 (per_delivered 40, tồn giảm, COGS), SI bill 40 từ DN
  (per_billed SO 40), DN2 giao 60 + SI2 bill 60 → SO Hoàn thành 100/100,
  cancel DN bị chặn khi SI còn ghi sổ (LINKED_DOCUMENTS), hủy SI rồi hủy DN2
  per_delivered về 40.
- M7-T03 DONE: DN submit fulfill reservation theo qty giao, DN cancel giữ chỗ lại
  cho SO còn ghi sổ; dropship DN không xuất kho/GL (giá vốn qua PI); DN/PR có bảng
  taxes kế thừa đơn hàng để SI/PI giữ VAT. Test chuỗi SO100@1000 VAT10, tồn 100@600:
  DN40 COGS24000 per_delivered40 reserve còn60, SI từ DN 44000 per_billed40,
  DN60+SI60 → SO Hoàn thành 100/100, hủy DN2 per về40 tồn60 reserve60,
  hủy DN1 bị LINKED_DOCUMENTS. Verify exit 0, 28/28. Checklist §8: ĐẠT.

## Kế hoạch M7-T04
- SQ submit cập nhật quote_status NCC trên RFQ; chuỗi MR→RFQ→SQ→PO→PR→PI
  nhận/bill từng phần, MR per_ordered, PO per_received/per_billed, SRBNB đối soát.
- Test số cụ thể + chọn SQ rẻ hơn làm PO.
- M7-T04 DONE: SQ submit cập nhật quote_status RFQ; PI kế thừa PR/PO ghi Nợ SRBNB
  đối trừ (trừ dòng chỉ định TK chi phí); material_request root kế thừa qua chuỗi;
  RFQ→nhiều SQ không chặn allowance. Test MR100→RFQ→SQ600/650→PO66000→PR60/PI39600
  (Nợ SRBNB36000)→PR40/PI26400, PO Hoàn thành, tồn 100/60000, MR per_ordered100.
  Verify exit 0, 28/28. Checklist §8: ĐẠT.

## Kế hoạch M7-T05
- SO beforeSubmit: credit limit theo trading_setting credit_limit_action
  (Block chặn/Warn ghi credit_warning/Ignore), exposure = dư nợ SI từ payment
  ledger + SO đã ghi sổ chưa bill (grand_total×(1-per_billed/100)) + đơn này.
- Tồn khả dụng: API GET /api/stock/availability?item=&warehouse= (tồn, reserved,
  khả dụng, projected) + field cảnh báo trên SO khi khả dụng < qty (không chặn).
- Test: limit 100000, SO 66000 qua, SO2 66000 Block chặn; Warn qua + warning;
  availability khớp bin/reserved.
- M7-T05 DONE: SO credit limit theo credit_limit_action (exposure = dư nợ SI +
  SO chưa bill + đơn này; Block/Warn/Ignore), stock_warning khi khả dụng < qty,
  API /api/stock/availability. Test limit100000: SO66000 qua + cảnh báo tồn 50<60,
  availability 50/50/0, SO2 Block chặn, Warn qua với cảnh báo 132000>100000.
  Verify exit 0, 28/28. Checklist §8: ĐẠT.

## Kế hoạch M7-T06
- Workflow phê duyệt PO (core WorkflowDef + applyWorkflowTransition/inbox M1-T13):
  Nháp → Chờ duyệt → Đã duyệt/Từ chối; ngưỡng po_approval_threshold trong
  trading_setting; PO > ngưỡng chưa duyệt bị chặn submit; tự duyệt bị chặn;
  API request-approval/approve/reject theo role.
- Test: ngưỡng 50000, PO 66000 submit chặn, tự duyệt chặn, người khác duyệt →
  submit qua; PO nhỏ không cần duyệt.
- M7-T06 DONE: PO approval workflow (Nháp→Chờ duyệt→Đã duyệt/Từ chối, inbox,
  forbidSelfApproval), ngưỡng po_approval_threshold chặn submit, API
  request-approval/approve/reject. Test PO66000>50000 chặn, tự duyệt chặn,
  role sai FORBIDDEN, quản lý duyệt qua, PO nhỏ Không cần duyệt, Từ chối chặn.
  Verify exit 0, 28/28. Checklist §8: ĐẠT.

## Kế hoạch M7-T07
- UI: slug/nav Bán hàng (Quotation/SO) + Mua hàng (RFQ/SQ/PO); panel chứng từ
  mua/bán trên doc-page: nút Tạo từ… (map targets từ API, tạo nháp đích + điều
  hướng), thanh tiến độ per_delivered/per_billed/per_received/per_ordered,
  sơ đồ liên kết nguồn/đích (API links), nút duyệt PO khi nháp.
- Seed dev thêm khách/NCC/hàng/kho mẫu nếu thiếu cho E2E; E2E chuỗi SO→DN→SI
  qua UI Tạo từ… + ảnh docs/screens/07-ban-hang.png.
- M7-T07 DONE: slug/nav Bán hàng+Mua hàng, TradingPanel (tiến độ per_*,
  Tạo từ… theo map targets, sơ đồ liên kết nguồn/đích, duyệt PO, cảnh báo
  credit/tồn) trên doc-page. E2E SO→Tạo Hóa đơn bán→ghi sổ→liên kết ngược
  per_billed 100%, ảnh docs/screens/07-ban-hang.png. Verify exit 0, 28/28.
  Checklist §8 giao diện: ĐẠT (chỉ packages/ui, 4 trạng thái panel, action
  theo docstatus/API).

## Kế hoạch M7-T08
- E2E đầu-cuối DB (trading-e2e.test.ts): MR→PO→PR→PI→trả NCC; SO→DN→SI→thu
  khách; TB cân, tồn đúng, outstanding 0, lãi gộp khớp tính tay.
  Số: mua 100@600 VAT10 PI66000 trả đủ; bán 60@1000 VAT10 SI66000 thu đủ;
  tồn 40/24000, COGS36000, doanh thu60000, lãi gộp24000.
- M7-T08 DONE: E2E đầu-cuối mua100@600→PI66000→trả đủ, bán60@1000→SI66000→thu đủ;
  tồn40/24000, COGS36000, doanh thu60000, lãi gộp24000, outstanding 0 hai phía,
  SRBNB 0, TB cân + glCheck balanced. Verify exit 0, 28/28. Checklist §8: ĐẠT.

## Kiểm toán §9 M7 (2026-12-13)
- K1 parity: Quotation/SO/RFQ/SQ/PO, mapping+per_*, reservation, credit limit,
  PO approval, UI Tạo từ/tiến độ/liên kết: CÓ. THIẾU P1: POS → M7-X1,
  CRM Lead/Opportunity → M7-X2, dropship đầu-cuối → M7-X3 (làm hết theo ADR-006).
  P2: blanket order, inter-company, sales return từ DN (credit note M4 có).
- K2 giao diện: panel chuỗi mua/bán đúng §5 (ảnh 07); sơ sài: form đơn hàng dùng
  DocForm chung chưa có panel tổng riêng như hóa đơn, chưa chọn qty từng phần khi
  Tạo từ (map còn lại toàn bộ), nav chưa có POS/CRM (X1/X2 bổ sung slug).
- K3 thuật toán: property mapping core 1000 mẫu (T01); allowance/progress có test
  chuỗi từng phần hai phía mua/bán.

## Kế hoạch M7-X1
- meta POS Profile/POS Invoice/POS Closing Entry; db/pos.ts controller: submit
  POS Invoice ghi GL doanh thu/thuế/phải thu + xuất kho COGS + thu tiền mặt/
  chuyển khoản đối trừ phải thu + payment ledger; đóng ca tổng hợp POS Invoice
  trong ca, chênh tiền mặt ghi GL điều chỉnh. Slug/nav POS.
- Test: bán quầy 10@5000 VAT10 thu tiền mặt 55000, tồn giảm, outstanding 0,
  đóng ca đếm thiếu 1000 → chênh -1000 GL cân.
- M7-X1 DONE: POS Profile/Invoice/Closing Entry; bán quầy ghi GL doanh thu/thuế/
  phải thu + xuất kho COGS + thu tiền đối trừ + payment ledger cùng transaction;
  đóng ca tiền mặt kỳ vọng vs đếm, chênh ghi GL điều chỉnh. Test bán 10@5000
  VAT10 thu 55000 outstanding 0 tồn còn 10, đóng ca thiếu 1000 GL cân.
  Verify exit 0, 28/28. Checklist §8: ĐẠT.

## Kế hoạch M7-X2
- meta Lead/Opportunity; db/crm.ts: convertLeadToOpportunity (tạo khách nếu
  chưa có + cơ hội), map Opportunity→Quotation (dòng hàng cơ hội), Quotation
  submit cập nhật Opportunity status; slug/nav CRM; API convert.
- Test: Lead → Opportunity 100000 → Quotation → SO, status cơ hội cập nhật.
- M7-X2 DONE: Lead/Opportunity, convertLeadToOpportunity (tạo khách, chặn
  chuyển đổi hai lần), map Opportunity→Quotation, Quotation submit cập nhật
  giai đoạn cơ hội, API convert, slug/nav CRM. Test Lead→Opp100000→QTN→SO.
  Verify exit 0, 28/28. Checklist §8: ĐẠT.

## Kế hoạch M7-X3
- Dropship đầu-cuối: SO dòng delivered_by_supplier → PO từ SO (chỉ dòng
  dropship) → PI đối ứng COGS (expense_account dòng) → DN giao thẳng không
  SLE/kho → SI; lãi gộp + tồn không đổi.
- M7-X3 DONE: dropship đầu-cuối SO10@10000 giao thẳng → PO70000 → PI Nợ COGS6320
  → DN không SLE/GL kho → SI100000, SO Hoàn thành, tồn 1560=0, lãi gộp 30000,
  TB cân. Verify exit 0 28/28; e2e exit 0, 18/18. Checklist §8: ĐẠT.

## Báo cáo kết thúc M7 Mua/Bán + mapping (2026-12-13, kiểm toán §9 K6)
### Đã làm
- M7-T01 mapper core + status updater tập trung trong lifecycle: per_delivered/
  per_billed/per_received/per_ordered + status + document_link cùng transaction,
  allowance theo tenant chặn vượt (migration 0036), property 1000 mẫu.
- M7-T02 Quotation→SO map qty còn lại, reservation tự động min(qty,khả dụng);
  T03 SO→DN→SI giao/bill từng phần, fulfill/restore reservation, thuế kế thừa;
  T04 MR→RFQ→SQ→PO→PR→PI, PI Nợ SRBNB đối trừ, quote_status RFQ.
- M7-T05 credit limit Block/Warn/Ignore + stock_warning + availability API;
  T06 PO approval workflow theo ngưỡng, chặn tự duyệt, inbox.
- M7-T07 UI nav Bán/Mua hàng, TradingPanel Tạo từ…/tiến độ/liên kết/duyệt PO,
  E2E UI chuỗi SO→SI, ảnh docs/screens/07-ban-hang.png.
- M7-T08 E2E đầu-cuối: mua100@600 PI66000 trả đủ, bán60@1000 SI66000 thu đủ,
  tồn40/24000, COGS36000, doanh thu60000, lãi gộp24000, outstanding 0, TB cân.
- Parity P1: X1 POS Profile/Invoice/Closing (bán quầy GL+kho+thu, đóng ca
  chênh tiền mặt), X2 CRM Lead→Opportunity→Quotation→SO, X3 dropship
  không qua kho lãi gộp đúng.
- Verify cuối: pnpm verify exit 0, 28/28; pnpm test:e2e exit 0, 18/18.
### Chưa làm / giới hạn trung thực
- P2: blanket order, inter-company, sales return từ DN (credit note M4 có),
  subscription/recurring (M5 P2), deferred revenue/dunning (M4 P2).
- Tạo từ… map toàn bộ qty còn lại (chưa chọn qty từng dòng trên UI; API có qtyByLine).
- Form đơn hàng dùng DocForm chung, chưa panel tổng riêng; POS chưa màn quầy
  chuyên dụng (dùng DocForm + slug), CRM chưa kanban pipeline.
- Reservation SO giữ theo khả dụng tại submit, chưa tự bổ sung khi hàng về;
  DN xuất vượt khả dụng do reservation của SO khác chưa chặn cứng.
- PO approval một cấp; chưa nhiều cấp theo ngưỡng bậc thang.
### Rủi ro
- Progress tính theo qty tổng các dòng (không trọng số giá trị) như đơn giản hóa
  đã ghi; đơn nhiều mặt hàng khác đơn vị cần cân nhắc khi dùng thật.
- Allowance mặc định 0%: giao/bill vượt đơn bị chặn cho tới khi cấu hình.
### Quyết định cần người
- Ưu tiên M8 Tài sản theo lộ trình hay bổ sung P2 blanket/inter-company trước.
- Ngưỡng duyệt PO + allowance + credit action mặc định cho doanh nghiệp thật.

## Kế hoạch M8 Tài sản (phiên 2026-12-13, ADR-006)
- Verify nền: timeout 600 pnpm verify exit 0, 28/28 (cache). Chống treo:
  fix-pg-perms + dọn /tmp/hass-pg-* trước verify, test đơn lẻ timeout ≤300
  trước verify toàn bộ, exit code ghi trực tiếp không qua pipe.
- T01 meta doctypes-asset + migration 0037 (asset_category/asset_record/
  depreciation_schedule/asset_event append-only) + db/asset.ts submit GL
  Dr2110/Cr3310 (từ PI: Cr3311 + document_link), cancel đảo, status in_use.
- T02 core/depreciation thuần T-DEP-1/2/3 + property 1000. T03 lịch + post
  idempotent JE Dr6350/Cr2140 + API chạy khấu hao. T04 movement + event ledger.
- T05 maintenance/repair/value adjustment. T06 disposal prorata lãi/lỗ.
- T07 UI tài sản + báo cáo + stocktake. T08 handover child + movement tự sinh.
- Kiểm toán §9: parity, M8-Xn P0/P1, e2e, báo cáo, push, dừng trước M9.
- M8-T01 DONE: meta Asset Category/Asset, migration 0037 asset_record +
  depreciation_schedule + asset_event append-only RLS, controller submit
  Dr2110/Cr3310, từ PI Cr3311 + document_link, cancel đảo GL, chặn hủy khi
  đã khấu hao/thanh lý. Test asset 2/2. Checklist §8: ĐẠT (transaction P4,
  Decimal, RLS; UI ở T07).
- M8-T02 DONE: core/depreciation thuần Decimal, T-DEP-1 300000x36,
  T-DEP-2 333.33/333.33/333.34, T-DEP-3 2000/1600/1280, prorata ngày,
  property 1000 mẫu Σ=cost-salvage NBV≥salvage. Checklist §8: ĐẠT.
- M8-T03 DONE: submit sinh lịch khấu hao, postDueDepreciation idempotent
  (SKIP LOCKED + status pending→posted cùng transaction JE Dr6350/Cr2140),
  API POST /api/assets/depreciation/run + register/detail. Test: lịch 36 kỳ
  300000, post 2 kỳ chạy lại 0, NBV 11400000. Checklist §8: ĐẠT.
- M8-T04 DONE: Asset Movement điều chuyển site/custodian, validate site thuộc
  company, asset_event append-only (GRANT chỉ SELECT/INSERT + trigger),
  hủy khôi phục vị trí cũ qua event đảo. Quyền theo site: user-permission
  hiện ở JWT claims (M1), chưa bảng riêng — ghi giới hạn. Checklist §8: ĐẠT.
- M8-T05 DONE: Asset Maintenance (event + next due), Asset Repair chi phí
  Dr6420/Cr1110 hoặc vốn hóa Dr2110 tăng nguyên giá + sinh lại lịch pending
  (35 kỳ tổng 14.100.000 sau vốn hóa 3.600.000), Asset Value Adjustment
  Dr2110/Cr4210 + sinh lại lịch; hủy đảo GL + nguyên giá. Checklist §8: ĐẠT.
- M8-T06 DONE: Asset Disposal prorata ngày (15/31 → 145161.29), NBV
  11254838.71, lỗ 254838.71 vào 8110 / lãi 800000 vào 7110 (thêm COA mẫu),
  GL một voucher cân 12.000.000, hủy đảo + khôi phục lịch pending.
  Checklist §8: ĐẠT.
- M8-T07 DONE: UI nav Tài sản cố định + slug mọi DocType tài sản, AssetPanel
  (NBV/lịch/sự kiện/nút ghi khấu hao, 4 trạng thái, 0 thẻ thô), Asset
  Stocktake child + đếm thiếu, assetRegisterSummary + API summary, seed tài
  sản mẫu, e2e asset.spec + ảnh 08-tai-san.png. Checklist §8 giao diện: ĐẠT.
- M8-T08 DONE: Asset Handover child table, bắt buộc ký xác nhận, submit sinh
  điều chuyển từng tài sản (event voucher Asset Handover), slug/nav.
  Checklist §8: ĐẠT.

## Kiểm toán §9 M8 (2026-12-13)
- K1 parity: Category/Asset/Movement/Maintenance/Repair/Value Adjustment/
  Depreciation schedule+job/Disposal/Stocktake/Handover/insurance/warranty/
  barcode: CÓ. THIẾU P1: khấu hao theo cost center → M8-X1; báo cáo bảo trì
  đến hạn → M8-X1; test RLS chéo tenant tài sản → M8-X2.
  P2: nhiều sổ khấu hao (finance book), tách/gộp tài sản, XDCB dở dang,
  tài sản thuê tài chính, in nhãn QR.
- K2 giao diện: nav nhóm Tài sản cố định, AssetPanel lịch/NBV/sự kiện;
  sơ sài: panel hiện 24 kỳ đầu, chưa màn báo cáo sổ tài sản riêng (API
  summary có), form dùng DocForm chung.
- K3 thuật toán: property khấu hao 1000 mẫu (T02), prorata + lãi/lỗ tính tay.
- M8-X1 DONE: field cost_center trên Asset, JE khấu hao gắn costCenterId,
  listMaintenanceDue + API /api/assets/maintenance/due; tách asset-reports.ts
  giữ file ≤300 dòng. M8-X2 DONE: test RLS chéo tenant asset_record/schedule
  0 dòng. Checklist §8: ĐẠT.

## Báo cáo kết thúc M8 Tài sản (2026-12-13, kiểm toán §9 K6)
### Đã làm
- T01 Asset Category/Asset: submit Dr2110/Cr3310, từ PI Cr3311+link, cancel đảo.
- T02 depreciation thuần: T-DEP-1 300000x36 tổng 10800000; T-DEP-2
  333.33/333.33/333.34; T-DEP-3 2000/1600/1280; prorata; property 1000 mẫu.
- T03 lịch + postDueDepreciation idempotent JE Dr6350/Cr2140 + API run.
- T04 Movement + asset_event append-only; T05 Maintenance/Repair vốn hóa/
  Value Adjustment sinh lại lịch pending; T06 Disposal prorata 145161.29,
  lỗ 254838.71 (8110), lãi 800000 (7110); T07 UI nav/panel/stocktake/summary
  + seed + e2e; T08 Handover ký xác nhận sinh điều chuyển.
- X1 khấu hao cost center + bảo trì đến hạn API; X2 RLS chéo tenant.
- Verify cuối exit 0, 28/28; e2e exit 0, 19/19 (asset.spec ảnh 08-tai-san.png).
### Chưa làm / giới hạn
- P2: nhiều sổ khấu hao, tách/gộp tài sản, XDCB dở dang, thuê tài chính,
  in nhãn QR; panel hiện 24 kỳ đầu; chưa màn báo cáo sổ tài sản riêng;
  quyền theo site ở JWT claims chưa bảng user-permission riêng;
  job khấu hao chạy qua API/function, chưa cron pg-boss riêng.
### Rủi ro
- Prorata tính theo tháng thanh lý từ ngày 1; tài sản đưa vào sử dụng
  giữa tháng kỳ đầu vẫn khấu hao đủ tháng (quy ước ghi rõ).
- Hủy thanh lý khôi phục lịch pending gốc; nếu đã sửa chữa vốn hóa sau
  thanh lý (bị chặn vì disposed) không phát sinh.
### Quyết định cần người
- Ưu tiên M9 báo cáo/in ấn theo lộ trình; chính sách khấu hao VN (khung
  thời gian TT45) cần kế toán xác nhận ở M10-T06.
- Task tiếp theo: M9-T01 (phiên sau theo ADR-006, phiên này dừng đúng chỉ thị).

## Kế hoạch M9 Báo cáo/In ấn/Import-Export (phiên 2026-12-13, ADR-006)
- Verify nền: timeout 600 pnpm verify exit 0, 28/28 (cache). Chống treo:
  fix-pg-perms + dọn /tmp/hass-pg-* trước verify, timeout cứng, test đơn lẻ trước.
- T01 financial-reports db (P&L/BS/Cash Flow từ projection, đối chiếu GL/TB) + API + UI.
- T02 report builder + saved views server (migration) + export CSV + UI.
- T03 print format theo DocType + letterhead company + PDF Playwright e2e.
- T04 import CSV/XLSX dry-run/lỗi từng dòng + batch COPY + export; 50k dòng <60s.
- T05 dashboard KPI/chart theo vai trò từ API thật, không mock.
- Kiểm toán §9 parity (deferred/dunning P2 cũ), M9-Xn P0/P1, e2e, push, dừng trước M10.

## Kế hoạch M9-T01
- packages/db/src/financial-reports.ts: profitLoss/balanceSheet/cashFlow Decimal chuỗi,
  đọc account_balance projection; cash flow phân loại đối ứng GL, đối soát biến động tiền.
- Test financial-reports.test.ts: P&L khớp GL, BS tài sản=nợ+vốn+lãi kỳ, CF 3 dòng + đối soát.
- API /api/accounting/reports/{profit-loss,balance-sheet,cash-flow}; UI trang báo cáo tài chính + nav.
- M9-T01 DONE: financial-reports P&L/BS/CF từ projection + đối soát GL; test 4/4
  (lãi 2.8tr, BS 12.8tr cân, CF KD 2.8/ĐT -4/TT 10, tiền cuối 8.8tr khớp, RLS).
  API 3 route + UI tab báo cáo tài chính + nav. Verify exit 0, 28/28 (db 162 test).
  Checklist §8: ĐẠT (Decimal chuỗi, server tính P1, 4 trạng thái, 0 thẻ thô).
  Giới hạn: BS/CF theo kỳ tháng projection; CF phân loại đối ứng (nợ/vốn=tài trợ,
  TSCĐ=đầu tư, còn lại kinh doanh) — vay ngắn hạn chưa tách khỏi phải trả.

## Kế hoạch M9-T02
- Migration 0038 report_view (tenant/user/doctype/name/config jsonb/shared, RLS).
- db/report-builder.ts: runReport chọn cột/filter eq/contains/gte/lte/groupBy
  count+sum Decimal server/exportCsv; save/list/get/delete view.
- API /api/reports/run|export|views kiểm quyền report/export theo DocType; UI builder + nav.
- M9-T02 DONE: migration 0038 report_view RLS; runReport cột/filter/group count+sum
  Decimal/export CSV; API quyền report/export theo DocType; UI builder lưu/mở/xóa view.
  Test 4/4 (nhóm KH01 2 HĐ tổng 3.300.000, CSV, view server, RLS, chặn field injection).
  Verify exit 0, 28/28. Checklist §8: ĐẠT. Giới hạn: filter 1 điều kiện trên UI
  (API nhiều), cột nhập tay theo fieldname, chưa chọn cột từ metadata dropdown.

## Kế hoạch M9-T03
- db/print-format.ts: getPrintData (document+child+letterhead company) +
  renderPrintHtml template theo DocType (hóa đơn: dòng hàng/thuế/tổng server;
  chung: field metadata), escape HTML, tiền định dạng vi-VN từ chuỗi server.
- API GET /api/print/:doctype/:name (HTML) + /pdf (Playwright chromium, ADR-011),
  quyền print theo DocType. UI print page dùng letterhead + nút tải PDF server.
- M9-T03 DONE: print-format letterhead company + template hóa đơn/chung, escape HTML;
  API HTML + PDF Playwright (ADR-011, quyền print), UI nút Tải PDF + letterhead.
  Test 2/2 (tổng 275.000, dòng hàng/thuế, RLS/null). Verify exit 0, 28/28.
  Checklist §8: ĐẠT. Giới hạn: template cố định theo DocType, chưa trình sửa mẫu in;
  PDF kiểm chứng thật ở e2e M9.

## Kế hoạch M9-T04
- db/import-file.ts: parseCsv (quote/CRLF) + parseXlsx tối thiểu (zip+sharedStrings,
  không thư viện mới). db/import-batch.ts: dry-run lỗi từng dòng, dòng đúng COPY
  batch (pg-copy-streams, ADR-012), cấp tên series theo block, trùng tên thành lỗi dòng.
- API POST /api/import/:doctype (csv text/xlsx base64, dryRun) quyền create; UI trang import.
- Test: CSV/XLSX parse, lỗi không hỏng dòng đúng, 50k dòng COPY <60s.
- M9-T04 DONE: parseCsv/parseXlsx tự viết; importBatch dry-run lỗi từng dòng,
  COPY staging→INSERT SELECT qua RLS (Postgres cấm COPY vào bảng RLS), tên series
  block, trùng tên lỗi dòng; API quyền create + UI import. Test 4/4, 50k dòng
  COPY 2.842ms (<60s). Verify exit 0, 28/28. Checklist §8: ĐẠT.
  Giới hạn: import tạo Nháp, không chạy hook controller từng dòng (một outbox tổng);
  XLSX sheet đầu, ô công thức lấy giá trị cached.

## Kế hoạch M9-T05
- db/dashboard.ts: KPI server theo vai trò (doanh thu/lãi kỳ, tiền, phải thu/trả
  từ payment ledger, giá trị tồn, đơn chờ, hóa đơn quá hạn, sắp hết hàng) +
  biểu đồ doanh thu/chi phí 12 tháng kèm percent server tính.
- API GET /api/dashboard (lọc section theo role); UI trang chủ thẻ số + biểu đồ cột.
- M9-T05 DONE: dashboard KPI server theo vai trò + biểu đồ 12 tháng percent server;
  API /api/dashboard; UI trang chủ thẻ số/biểu đồ cột, 4 trạng thái, 0 mock.
  Test 2/2 (Accountant doanh thu 3.3tr/lãi 2.8tr/tiền 9.5tr/AR 3.3tr/AP 1.1tr;
  Stock User không thấy tài chính). Verify exit 0, 28/28. Checklist §8: ĐẠT.

## Kiểm toán §9 M9 (2026-12-13)
- K1 parity báo cáo/in/import/dashboard: P&L/BS/CF, report builder+saved view server,
  print+PDF+letterhead, import CSV/XLSX dry-run+COPY, dashboard vai trò: CÓ.
  THIẾU: deferred revenue (M4-X4 P2 cũ) → M9-X1 P1; dunning (M4-X5) → M9-X2 P1;
  báo cáo so sánh kỳ trước → M9-X3 P1. P2: trình sửa print format, pivot/scheduled
  report email, dashboard tự cấu hình widget, import cập nhật bản ghi cũ.
- K2 giao diện: nav Kế toán đủ báo cáo tài chính/tùy biến/import; trang chủ dashboard.
  Sơ sài: builder cột nhập tay, biểu đồ cột đơn giản, print preview chưa letterhead đầy đủ.
- K3 thuật toán: đối soát BS/CF/P&L với GL/TB; import 50k 2.842ms; sẽ chạy e2e M9.
- Kế hoạch M9-X1: migration 0039 deferred_revenue+entry RLS, TK 3380 vào COA mẫu;
  createDeferredRevenue Dr5110/Cr3380; recognizeDue Dr3380/Cr5110 idempotent theo kỳ.
- M9-X1 DONE: deferred revenue migration 0039 + TK3380 COA mẫu; setup/ghi nhận
  idempotent, test 2/2 (12tr/12th, 3th=3tr, 3380 còn 9tr, completed, trùng chặn).
  API tài chính. Verify exit 0, 28/28. Checklist §8: ĐẠT.
- Kế hoạch M9-X2: dunning từ payment ledger quá hạn, cấp 1 (>0 ngày), 2 (>30),
  3 (>60), unique (invoice,level) idempotent; API generate/list.
- M9-X2 DONE: dunning cấp 1/2/3 từ payment ledger, unique idempotent + outbox;
  test 1/1 (75 ngày cấp 3, 10 ngày cấp 1, chưa hạn/đã trả không sinh, chạy lại 0).
  API generate/list. Verify exit 0, 28/28. Checklist §8: ĐẠT.
- Kế hoạch M9-X3: profitLossComparative (kỳ trước cùng độ dài) + balanceSheet
  so sánh đầu kỳ, chênh lệch/% server tính; API compare=1; UI hiện cột kỳ trước P&L.
- M9-X3 DONE: P&L/BS so sánh kỳ trước (tháng lịch liền trước), chênh lệch/% server;
  test 2/2 (doanh thu +1tr/+50%, BS 14.5tr so 12tr cân cả hai); API comparative +
  UI dòng so sánh P&L; e2e reports.spec mới. Verify exit 0, 28/28. §8: ĐẠT.

## Báo cáo kết thúc M9 Báo cáo/In ấn/Import-Export (2026-12-13, kiểm toán §9 K6)
### Đã làm
- T01 P&L/BS/Cash Flow từ projection, đối soát GL/TB (lãi 2.8tr, BS 12.8tr cân,
  CF KD 2.8/ĐT -4/TT 10tr, tiền cuối 8.8tr khớp) + API + UI tab + nav.
- T02 report builder cột/filter/group count+sum Decimal/export CSV, saved views
  server migration 0038 RLS, quyền report/export; UI builder.
- T03 print format letterhead company, template hóa đơn/chung, HTML + PDF
  Playwright server (ADR-011), quyền print, nút Tải PDF.
- T04 import CSV/XLSX parser tự viết, dry-run lỗi từng dòng, COPY staging→RLS
  (ADR-012), 50k dòng 2.842ms; API quyền create + UI import.
- T05 dashboard KPI/biểu đồ 12 tháng theo vai trò, trang chủ, 0 mock.
- X1 deferred revenue (12tr/12th, ghi nhận idempotent, TK3380); X2 dunning
  cấp 1/2/3 idempotent + outbox; X3 so sánh kỳ trước P&L/BS (+50% doanh thu mẫu).
- Verify exit 0, 28/28; e2e exit 0, 20/20 (reports.spec: dashboard, tài chính,
  builder+lưu view, import khô, PDF %PDF; ảnh docs/screens/09-dashboard.png).
### Chưa làm / giới hạn
- P2: trình sửa print format/letterhead, pivot + scheduled report email,
  dashboard tự cấu hình widget, import cập nhật bản ghi cũ + hook từng dòng,
  builder chọn cột từ metadata dropdown, gửi email dunning thật (mới outbox).
- BS/CF theo kỳ tháng projection; CF phân loại đối ứng đơn giản (nợ/vốn=tài trợ);
  XLSX sheet đầu/ô công thức cached; deferred chưa gắn tự động từ Sales Invoice.
### Rủi ro
- PDF phụ thuộc Chromium Playwright trên máy chạy API; import file lớn qua
  base64 JSON (giới hạn 100k dòng) chưa streaming upload.
### Quyết định cần người
- Ưu tiên M10 vận hành/AI theo lộ trình; mẫu báo cáo VN (TT133/TT99) và
  chính sách dunning/deferred cho doanh nghiệp thật cần kế toán xác nhận M10-T06.
- Task tiếp theo: M10-T01 (phiên sau theo ADR-006, phiên này dừng đúng chỉ thị).

## Phiên M10-T01..T04 (13/12/2026)
- Baseline verify exit 0, 28/28 tại 77c43a6. ADR-006 tự động, P10 tự quyết an toàn.
- Chống treo: fix-pg-perms + dọn /tmp/hass-pg-* trước verify, timeout 600, test đơn lẻ trước verify.

## Kế hoạch M10-T01
- core/auth.ts thuần node:crypto: scrypt hash/verify (tương thích hash seed cũ),
  TOTP RFC6238 base32, token hash, API key, webhook HMAC, RateLimiter cửa sổ cố định.
- migration 0040: refresh token (family+rotation+reuse revoke), password reset,
  api_key (hash+scope+revoke), webhook endpoint/delivery, app_user totp; RLS mọi bảng.
- db/auth.ts: rotation/reuse-detection, reset dùng 1 lần, API key auth, webhook ký+queue.
- api/auth.ts + app.ts: login/refresh/logout/reset/2FA/api-keys/webhooks, rate limit
  login+API 429 RATE_LIMITED, requireAuth nhận API key + scope read/write.
- Web: lib/api.ts tự refresh khi 401, login thêm ô mã 2FA. Seed giữ hass-dev, hash format mới.
- M10-T01 DONE: core/auth (scrypt tương thích seed cũ, TOTP RFC6238 khớp 5 vector
  RFC, webhook HMAC, RateLimiter), migration 0040 RLS (refresh family rotation +
  reuse thu hồi cả family, reset 1 lần/1h, api_key hash+scope+revoke, webhook
  endpoint/delivery, totp), db/auth + outbox xếp webhook trừ auth.*, API /auth/*
  (login 2FA, refresh, logout, reset, 2FA setup/enable/disable, api-keys, webhooks),
  requireAuth nhận API key scope read/write/admin, rate limit login 30/15ph +
  API 1200/ph 429 RATE_LIMITED, web tự refresh khi 401 + ô mã 2FA ở login.
  Seed giữ nguyên tài khoản/mật khẩu hass-dev (hash format mới), README ghi rõ.
  Test: core 5/5, db 4/4, api 4/4; verify exit 0, 28/28 (3m48, db test 223s).
  Checklist §8: ĐẠT (1 transaction ghi, RLS chéo tenant test, envelope RATE_LIMITED,
  không secret gốc trong DB/repo, file ≤300 dòng). Giới hạn: rate limiter bộ nhớ
  tiến trình (nhiều instance cần kho chung — T05/T07); reset token đi qua hàng đợi
  email M10-T02, chưa SMTP thật; access token 1h.

## Kế hoạch M10-T02 (+X1 UI)
- migration 0041: notification (user text, type, title/body, doctype/doc, read_at)
  + email_queue (to/subject/body/status queued|sent|failed, attempts) RLS.
- db/notification.ts: createNotification (+email queue nếu có email user),
  list/unreadCount/markRead/markAllRead, processEmailQueue (chưa SMTP: giữ queued,
  ghi giới hạn; sender tiêm được cho test/tích hợp sau).
- collab: assignDocument → notification assignment; addComment parse mention
  @email → notification mention (trừ tác giả), cùng transaction.
- API /api/notifications (+unread-count, :id/read, read-all), POST assign chứng từ.
- M10-X1 UI: chuông badge chưa đọc ở topbar + trang /app/inbox 4 trạng thái.
- M10-T02 DONE: migration 0041 notification+email_queue RLS; db/notification
  (create+email queue+outbox cùng transaction, list/unread/markRead/markAll,
  processEmailQueue sender tiêm được); collab assign→notification assignment,
  comment mention @email→notification mention (trừ tác giả, email lạ bỏ qua);
  API /api/notifications(+unread-count/read/read-all), POST /api/:doctype/:id/assign
  kiểm quyền write + người nhận thuộc tenant, GET/POST email-queue (System Manager).
  Test db 4/4 + collab 1/1; verify exit 0, 28/28. Checklist §8: ĐẠT.
  Giới hạn: chưa SMTP thật — email nằm queued, process trả configured=false;
  mention theo @email (chưa autocomplete người dùng trong ô bình luận).
- M10-X1 DONE: chuông badge chưa đọc ở topbar (poll 30s, số thật từ API) +
  trang /app/inbox danh sách notification, đánh dấu đã đọc/tất cả, bấm mở chứng từ,
  đủ 4 trạng thái loading/error/empty/data, chỉ packages/ui, 0 mock.
  Verify exit 0, 28/28; build có route /app/inbox. Checklist §8 giao diện: ĐẠT.

## Kế hoạch M10-T03 (+X2 ⌘K)
- migration 0042: unaccent + document.search_text/search_vector (trigger cập nhật
  khi name/doctype/data đổi, backfill), GIN tsvector + gin_trgm search_text.
- db/search.ts globalSearch: UNION theo DocType user có quyền read; ifOwner →
  owner=user; User Permission → điều kiện SQL; tenant+RLS; xếp hạng ts_rank+similarity;
  tìm không dấu khớp có dấu (unaccent cả hai phía).
- API GET /api/search?q= ; M10-X2: ⌘K gõ ≥2 ký tự gọi API thật, nhóm Bản ghi.
- Test chứng minh không lộ: DocType không quyền, ifOwner người khác, site ngoài
  User Permission, tenant khác — đều không xuất hiện.
- M10-T03 DONE: migration 0042 unaccent + search_text/search_vector trigger +
  backfill + GIN tsvector (bỏ gin_trgm toàn văn: phình WAL khi nhập 100k, /tmp đầy;
  similarity/ILIKE trong phạm vi tenant+doctype, trigram name từ 0008 còn đó).
  db/search globalSearch lọc quyền trong SQL (role read/ifOwner/User Permission/
  tenant), API GET /api/search. Test 4/4 chứng minh không lộ: DocType bí mật,
  ifOwner người khác, site ngoài quyền, tenant khác; tìm không dấu khớp có dấu;
  trigger cập nhật khi sửa chứng từ. Verify exit 0, 28/28. Checklist §8: ĐẠT.
  Giới hạn: search_text cắt 1000 ký tự đầu; similarity không index trigram toàn văn.
- M10-X2 DONE: ⌘K gõ ≥2 ký tự debounce 250ms gọi /api/search thật, nhóm "Bản ghi",
  keywords không dấu để cmdk khớp, bấm mở chứng từ; CommandPalette thêm
  onQueryChange + keywords. Verify exit 0, 28/28 (chạy cùng T03), web build xanh.
  Checklist §8 giao diện: ĐẠT (0 mock, quyền lọc ở server).

## Kế hoạch M10-T04 (+X3 UI)
- core/ai.ts thuần deterministic: parseNaturalFilter tiếng Việt (DocType theo từ
  khóa, trạng thái, ưu tiên, số tiền triệu/tỷ, khoảng ngày, khách/NCC) → filter
  có giải thích, phần không hiểu liệt kê rõ, không bịa; explainApiError theo mã §3-A10.
- db/ai.ts summarizeDocument chỉ SELECT: kiểm quyền read, tóm tắt từ dữ liệu thật
  (trường tiền/trạng thái/dòng con/bình luận/audit), test không mutation
  (version/data/audit/outbox không đổi), ngoài quyền bị chặn.
- API POST /api/ai/filter (parse + chạy list có quyền), /api/ai/explain-error,
  GET /api/ai/summarize/:doctype/:id. Tuyệt đối không mutation.
- M10-X3 UI panel "Hỏi AI" /app/ai + mục trong ⌘K, ErrorState khi lỗi.
- M10-T04 DONE: core/ai parser NL→filter deterministic tiếng Việt (DocType,
  chưa/đã thanh toán, quá hạn, docstatus, ưu tiên, tháng/tuần/năm, tiền
  triệu/tỷ, khách/NCC; không hiểu nói rõ + gợi ý, không bịa) + explainApiError
  theo mã §3-A10 (mã lạ giữ thông điệp gốc). db/ai summarizeDocument chỉ SELECT,
  kiểm quyền read/permlevel/User Permission, tóm tắt từ dữ liệu thật.
  API /api/ai/filter|explain-error|summarize — không mutation nào.
  List engine so sánh numeric cho trường tiền (sửa so chuỗi "9">"10").
  Test core 6/6, db 3/3 (snapshot version/data/audit/outbox không đổi sau tóm tắt;
  ngoài quyền chặn; filter budget numeric đúng). Verify exit 0, 28/28. §8: ĐẠT.
  Giới hạn: parser theo quy tắc, từ vựng giới hạn trong danh sách từ khóa;
  chưa soạn văn bản tự do/LLM (đúng chủ đích không gọi ngoài).
- M10-X3 DONE: trang /app/ai "Hỏi AI" + mục trong ⌘K; hỏi tiếng Việt hiện
  giải thích + chip filter + kết quả thật, nút Tóm tắt/Mở từng bản ghi,
  gợi ý câu hỏi khi chưa hiểu, đủ 4 trạng thái, ErrorState khi API lỗi,
  chỉ packages/ui, 0 mock. Verify exit 0, 28/28 (chạy cùng T04). §8 giao diện: ĐẠT.
- Task kế tiếp: M10-T05 (quan sát/backup) theo ADR-006, phiên này dừng đúng chỉ thị T01-T04.

## Phiên M10-T05..T08 + kiểm toán cuối (13/12/2026)
- Baseline main 712c2e4 (M10-T01..T04+X1..X3 DONE). ADR-006 tự động, P10 tự quyết an toàn.
- Chống treo: fix-pg-perms + dọn /tmp/hass-pg-* trước verify, timeout ≤600, test đơn lẻ trước verify.
- ADR-013 (P8/P10): không thêm thư viện OTel nặng; tracer/metrics tối thiểu tương thích
  OTLP/HTTP JSON + console, tắt mặc định (OTEL_ENABLED=1 mới export). Ghi DECISIONS.md ở T05.

## Kế hoạch M10-T05 (+X4 đính kèm object storage tách theo §6)
- apps/api/src/observability.ts: span theo request (traceparent/x-trace-id), metrics
  Prometheus text (requests/duration/errors), exporter console/OTLP/memory, /health sâu
  (DB SELECT 1 + migration version từ _migrations, DB lỗi → 503), /metrics (token tùy chọn).
- db/audit.ts writeAuthAudit; audit login success/fail/2FA fail/reset request+confirm/
  API key create+revoke vào audit_log (doctype=Auth). Email không tồn tại: không có
  tenant nên chỉ đếm metric, không ghi audit (giới hạn ghi rõ).
- scripts/backup-restore.sh: wrapper pg_dump -Fc/pg_restore khi có binary; máy không có
  pg_dump (embedded PG) dùng scripts/backup-restore.mjs logical JSON qua pg thật.
- Test observability.test.ts: health/metrics/trace/audit/backup→xóa→restore đếm khớp +
  fake pg_dump chứng minh wrapper. app.ts/auth.ts nối dây.
- M10-T05 DONE: observability.ts span traceparent/x-trace-id + metrics Prometheus
  (requests/duration p95/uptime), exporter console/OTLP/memory tắt mặc định
  (ADR-013); /health sâu DB+migrationVersion (DB lỗi/chưa migrate → 503),
  /metrics token tùy chọn; audit Auth login_success/failed/2fa_failed/reset
  requested+completed/api_key_created+revoked vào audit_log; backup-restore.sh
  wrapper pg_dump -Fc/pg_restore + fallback logical JSON (loại partition con,
  cột mảng text[]), test backup→xóa user+FK→restore đếm khớp trên embedded PG,
  fake pg_dump chứng minh wrapper. Test đơn lẻ 9/9 xanh. Checklist §8: ĐẠT.
  Giới hạn: email không tồn tại không ghi audit (không có tenant); metrics bộ nhớ
  tiến trình; OTel chưa auto-instrumentation/sampling chuẩn SDK.
- Verify T05 exit 0, 28/28 (2m59).

## Kế hoạch M10-X4 (tách từ T05 theo §6): object storage đính kèm
- storage.ts: LocalDisk (mặc định ~/.local/share/hass-attachments, ngoài repo,
  ATTACHMENT_STORAGE_DIR) + S3-compatible SigV4 path-style (STORAGE_DRIVER=s3,
  S3_ENDPOINT/BUCKET/ACCESS_KEY/SECRET_KEY/REGION), chặn key traversal.
- attachments.ts: POST upload contentBase64 (quyền write, ≤10MB cấu hình,
  allowlist loại file, chặn html/svg/executable), GET download (quyền read,
  tenant+document khớp, content-disposition attachment + nosniff).
  Bỏ route metadata-only cũ trong documents.ts; UI timeline upload nội dung thật
  + nút tải xuống.
- Test: upload→download khớp byte, tenant B không tải được, loại cấm/quá lớn 422.
- M10-X4 DONE: storage đĩa local ngoài repo (ATTACHMENT_STORAGE_DIR, mặc định
  ~/.local/share/hass-attachments) + S3-compatible SigV4 path-style qua env;
  upload contentBase64 quyền write, allowlist loại (chặn html/svg/executable),
  ≤10MB (ATTACHMENT_MAX_BYTES), download quyền read+tenant+document khớp,
  disposition attachment+nosniff; bỏ route metadata-only; UI timeline upload
  nội dung thật + nút Tải xuống. Test chéo tenant bị chặn, khớp byte. §8: ĐẠT.
  Giới hạn: base64 JSON (chưa multipart streaming), S3 chưa test với endpoint thật.
- Verify X4 exit 0, 28/28 (1m22).

## Kế hoạch M10-T06 Localization VN [CẦN KẾ TOÁN XÁC NHẬN]
- core/format.ts: formatMoneyVN/formatNumberVN (Decimal string, nhóm nghìn '.',
  thập phân ',', VND 0 lẻ mặc định), formatDateVN dd/MM/yyyy, formatDateTimeVN.
- migration 0043: localization_setting + einvoice_issue, RLS cả hai.
- db/localization.ts: mẫu COA TT133/TT99 dạng KHUNG CẤU HÌNH chọn được (dựa COA
  mẫu hiện có, status awaiting_accountant_confirmation, KHÔNG khẳng định tuân
  thủ quy định), apply chọn mẫu cho company + lưu cấu hình; payload hóa đơn điện
  tử mapping từ Sales Invoice đã ghi sổ, queue qua outbox, trạng thái phát hành,
  KHÔNG gọi nhà cung cấp thật/không bịa chuẩn pháp lý.
- API /api/localization/* (System Manager cấu hình, Accountant xem/queue).
- Test core format + db localization (chọn mẫu, payload khớp số, queue idempotent,
  chưa cấu hình provider bị chặn, RLS chéo tenant).
- M10-T06 DONE [CẦN KẾ TOÁN XÁC NHẬN]: format vi-VN core (tiền VND 0 lẻ/₫,
  ngoại tệ 2 lẻ, nhóm nghìn '.', thập phân ',', ngày dd/MM/yyyy, Decimal string
  không float; web accounting dùng chung); migration 0043 localization_setting
  + einvoice_issue RLS; mẫu COA TT133/TT99 KHUNG CẤU HÌNH chọn được dựa COA mẫu
  hiện có, status awaiting_accountant_confirmation + note rõ (không khẳng định
  tuân thủ thông tư); hóa đơn điện tử hook: cấu hình provider/config, payload
  mapping từ Sales Invoice đã ghi sổ, queue qua outbox idempotent, ghi kết quả
  provider, KHÔNG gọi nhà cung cấp thật/không bịa chuẩn pháp lý; API
  /api/localization/*. Test core 4/4 + db 3/3. Checklist §8: ĐẠT.
  Giới hạn: chưa UI cấu hình localization; danh mục TT133/TT99 thật và định
  dạng hóa đơn điện tử pháp lý chờ kế toán/nhà cung cấp xác nhận.
- Verify T06 exit 0, 28/28 (4m44; sửa subpath @hass/core/format tránh node:crypto vào bundle web).

## Kế hoạch M10-T07 Tải/hiệu năng
- k6 không có trên máy → scripts/load-test.mjs Node tương đương (ghi rõ):
  embedded PG thật, migrate+seed, nạp LOAD_DOCS document + LOAD_GL GL entry
  cân bằng theo lô, đo list đồng thời LOAD_USERS + general-ledger + post
  voucher JE create+submit qua API inject; in p50/p95/p99/max + điều kiện máy.
- Mục tiêu TASKS: p95 list <300ms, post voucher <200ms; số thật, không bịa.
  p95 list ≥300ms thì tối ưu index rồi đo lại.
- M10-T07 DONE: k6 không có trên máy → scripts/load-test.mjs Node tương đương.
  Đo thật embedded PG + Fastify inject cùng máy (4 CPU danh nghĩa, quota chia
  sẻ ~1.5 CPU, RAM 8.4GB, Node v24.22.1), dữ liệu 100.005 document +
  1.000.002 GL entry: list Task limit=50 p95 users=1: 10.8ms; users=20:
  227ms (309 rps); users=100: 260.5ms (499.5 rps, 500 request, 0 lỗi) ĐẠT
  <300ms; post voucher JE create+submit p95 93.3ms ĐẠT <200ms (p99 579ms do
  checkpoint/WAL); general-ledger report p95 1630ms (chưa có mục tiêu, sort
  theo account path trên 1M dòng — P2 tối ưu sau). Trước tối ưu list 100 user
  p95 478.9ms; tối ưu: migration 0044 index (tenant,doctype,name,id),
  withTenant 1 round-trip, list SELECT cột tường minh (bỏ search_vector/text),
  pool mặc định 20 (DATABASE_POOL_MAX). Seed 100k doc 13.9s, 1M GL 132.6s.
  Giới hạn: inject không qua mạng/TLS, 1 instance, chưa đo k6 thật/nhiều node.
- Verify T07 exit 0, 28/28 (4m26).

## Kế hoạch M10-T08 Bảo mật
- Test rà RLS tự động mọi bảng (thiếu RLS/policy phải rỗng; ngoại lệ tenant/
  _migrations; partition gl_entry kiểm riêng).
- Fuzz API: JSON hỏng/sai kiểu/SQLi/XSS/oversize → envelope đúng mã, không
  500 lộ stack; headers bảo mật; webhook SSRF chặn URL nội bộ/metadata;
  API key scope read không ghi. Search/AI không lộ quyền đã có test T03/T04.
- docs/security-owasp.md checklist OWASP đối chiếu hiện trạng + giới hạn.
- M10-T08 DONE: test rà RLS tự động (bảng tenant thiếu RLS/policy = rỗng,
  ngoại lệ tenant/_migrations; phát hiện partition gl_entry thiếu RLS riêng
  → migration 0045 bật+force+policy từng partition); fuzz API JSON hỏng 400/
  sai kiểu 422/SQLi/XSS/oversize 413 đều envelope VALIDATION, không 500/stack;
  KernelError map toàn cục đúng mã; headers bảo mật + CORS allowlist
  (CORS_ORIGINS, mặc định localhost); webhook SSRF chặn localhost/IP nội bộ/
  metadata/credentials/non-http ở tạo+gửi (giới hạn DNS rebinding ghi rõ);
  API key read không ghi được; search/AI không lộ quyền đã có test T03/T04;
  docs/security-owasp.md checklist A01-A10 + giới hạn. Test api 4/4, db 6/6.
  Checklist §8: ĐẠT.
- Verify T08 exit 0, 28/28 (4m59).

## Kiểm toán cuối dự án §9+§10 (bắt đầu)
- TASKS còn M1-X1/M4-X4/M4-X5 chưa đánh dấu nhưng đã làm (document-ops
  copy/rename/merge; deferred/dunning ở M9-X1/X2) → sửa trạng thái khi chốt.
- P1 phát sinh: M10-X5 tối ưu general-ledger report (p95 1630ms trên 1M GL);
  M10-X6 UI cấu hình localization VN (T06 mới có API). P0: không phát hiện.
- M10-X5 DONE: generalLedger duyệt tài khoản theo path + truy vấn từng tài
  khoản bằng index mới 0046 (tenant,company,account,posting_date,created_at,id)
  với LIMIT còn lại; reports test xanh, thứ tự/số dư giữ nguyên.
- M10-X6 DONE: UI /app/accounting/localization + nav Kế toán: cảnh báo cần kế
  toán xác nhận, chọn mẫu COA TT133/TT99 cho company, cấu hình provider hóa
  đơn điện tử, danh sách yêu cầu phát hành, đủ loading/error/empty/data.
- Đóng gói: Dockerfile target api (Playwright/Chromium cho PDF) + web,
  docker-compose postgres+api+web healthcheck/volume, .env.example đầy đủ
  không secret thật, .dockerignore, README vận hành/backup/quan sát/hiệu
  năng/bảo mật/localization. Máy vòng lặp không Docker nên chưa build image
  thật; compose YAML đã kiểm cú pháp.

## Báo cáo kiểm toán cuối dự án M0-M10 (§9 K6 + §10, 13/12/2026)
### Parity CÓ
- M0 nền tảng: monorepo, RLS, envelope, auth, seed, CI/e2e. M1 kernel:
  metadata, lifecycle, naming, quyền 4 lớp, audit, workflow, copy/rename/
  merge, comment/assign/share/tag/attachment, import dry-run, versioning.
- M2 UI Linear: shell, DataList, DocForm, ChildGrid, ⌘K, peek, phím tắt,
  saved views, bulk, kanban/calendar, print preview, dark mode.
- M3 kế toán: COA ltree, GL append-only partition, JE, opening, đa tiền tệ,
  finance book, budget, period closing, trial balance/GL report.
- M4 thuế/hóa đơn: tax engine, SI/PI, pricing, payment terms, discount,
  credit limit, e-invoice hook, deferred revenue, dunning.
- M5 thanh toán: payment ledger/phân bổ/FX, aging, bank/reconcile,
  write-off/withholding, payment request.
- M6 kho: SLE/bin, moving average/FIFO, repost lùi ngày, batch/serial FEFO,
  landed cost, pick/putaway, reservation, in-transit, quality, reorder.
- M7 mua/bán: Quotation/SO/RFQ/SQ/PO, mapping chuỗi, approval, credit,
  POS + đóng ca, CRM Lead/Opportunity, dropship.
- M8 tài sản: vòng đời, khấu hao, schedule job, movement, maintenance/
  repair/value adjustment, thanh lý, handover, stocktake.
- M9 báo cáo: P&L/BS/CF + so sánh kỳ, report builder, print/PDF, import
  CSV/XLSX 50k, dashboard, deferred/dunning.
- M10 vận hành: auth 2FA/API key/webhook/rate limit, notification/inbox,
  global search, AI chỉ đọc, observability/health/metrics/audit đăng nhập,
  backup/restore, object storage, localization VN, tải 1M GL, bảo mật/OWASP.
### THIẾU / P2 còn lại (chưa làm, chờ chủ dự án quyết)
- M2: saved views đồng bộ server đầy đủ, API bulk, calendar lưới tháng.
- M5: subscription/recurring, payment gateway, đánh giá lại FX cuối kỳ,
  tạm ứng nhân viên, chiết khấu thanh toán sớm, bank clearance date.
- M7: blanket order, inter-company, sales return trực tiếp từ DN.
- M8: nhiều sổ khấu hao, tách/gộp tài sản, XDCB dở dang, thuê tài chính.
- M9: trình sửa print format, pivot/scheduled report email, dashboard tự
  cấu hình widget, import cập nhật bản ghi cũ.
- M10/vận hành: SMTP thật (email đang queued), rate limit kho chung nhiều
  instance, OTel auto-instrumentation, quét CVE CI, DNS rebinding webhook,
  multipart upload streaming, S3 test endpoint thật, k6/nhiều node, GL
  report đo lại sau X5 trên 1M dòng, Docker image build thật trên máy có Docker.
- Nghiệp vụ VN: danh mục TT133/TT99 thật + định dạng hóa đơn điện tử pháp lý
  chờ kế toán/nhà cung cấp xác nhận (không tự khẳng định tuân thủ).
### Rủi ro / quyết định cần người
- Ưu tiên P2 nào làm tiếp; chọn nhà cung cấp HĐĐT/SMTP/S3; hạ tầng deploy
  (server/domain/TLS) và chính sách backup mã hóa; kế toán xác nhận COA.
- Kết quả cuối: timeout 600 pnpm verify exit 0, 28/28 (4m50);
  timeout 600 pnpm test:e2e exit 0, Playwright 20/20 (58.9s).
  M10-T05..T08 + X4/X5/X6 DONE, đóng gói + kiểm toán toàn dự án xong.

## Chạy app thật + ảnh final (14/12/2026)
- Cách chạy: tái sử dụng harness e2e `scripts/e2e-api.mjs` (embedded PostgreSQL
  thật + migrate + seed dev SEED_DEV=1 + API build sẵn) cổng API 4100, web
  `pnpm start -p 3100` (build sẵn, HASS_API_URL=http://127.0.0.1:4100).
  Trước khi chạy: `bash scripts/fix-pg-perms.sh` + dọn `/tmp/hass-pg-*`.
- Kiểm chứng HTTP thật: GET /health 200 (db ok, migration
  0046_gl_report_index.sql, 45 migrations); POST /auth/login
  admin@mau.local/hass-dev 200 trả token; web /login 200; dữ liệu seed trả về
  qua API (3 Task, 2 khách, 2 mặt hàng, 1 tài sản).
- Dữ liệu demo: seed quá ít nên thêm `scripts/demo-data.mjs` tạo QUA API THẬT
  (ghi chú [demo], tự bỏ qua nếu đã có): 3 khách, 3 mặt hàng SP-003..005,
  3 phiếu nhập kho STE-2026-00001..3, 5 hóa đơn bán ghi sổ SINV-2026-00001..5
  (tổng 8,25tr/10,516tr/6,215tr/9,68tr/4,84tr), 3 phiếu thu PAY-2026-00001..3
  phân bổ hết, 3 tài sản AST-2026-00002..4, bút toán vốn 500tr/chi phí thuê
  18tr/hàng nhận chưa có hóa đơn 32,18tr (Dr 6422/Cr 3311 để lợi nhuận đúng
  nghĩa), 3 công việc. Dashboard Công ty Thương mại Mẫu: doanh thu 35,91tr,
  lợi nhuận 17,91tr, tiền 501,465tr, phải thu 20,036tr, tồn kho 32,18tr.
- Ảnh final Playwright đăng nhập thật, viewport 1440x900, chờ dữ liệu load:
  docs/screens/final-dashboard.png, final-danh-sach-chung-tu.png (/app/task),
  final-hoa-don.png (chi tiết SINV-2026-00004), final-kho.png (/app/stock/bins),
  final-thanh-toan.png (/app/payment-entry),
  final-bao-cao-tai-chinh.png (P&L khớp dashboard), final-tai-san.png,
  final-command-palette.png (Ctrl+K tìm "Minh Phát" ra bản ghi thật).
  Đã tự mở xem cả 8 ảnh: không trắng/skeleton/lỗi, số thật. Điểm chưa đẹp còn
  thấy (không sửa trong phiên này): tiêu đề danh sách "Payment Entry"/"Asset"
  còn tiếng Anh, cột phải bị cắt ở danh sách rộng, tiền hiện 2 số lẻ ",00",
  biểu đồ dashboard thưa (2 tháng dữ liệu), ô chọn công ty ở topbar xuống dòng.
- README: bổ sung đường Docker Compose từng bước cho Windows (PowerShell,
  cổng 3000/4000/5432, SEED_DEV, tài khoản mẫu), lệnh tạo dữ liệu demo,
  cổng dev. Docker image vẫn chưa build thật trên máy này (không có Docker) —
  giới hạn cũ giữ nguyên; đường đã kiểm chứng thật là embedded PG + API + web.
