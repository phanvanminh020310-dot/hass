# TASKS.md
Trạng thái: TODO | DOING | DONE | BLOCKED. Mỗi task ≤6 file. "Spec" trỏ về mục AGENTS.md.
Định dạng: ID | tiêu đề | phụ thuộc | spec | acceptance (kiểm tra được bằng máy)

## M0: Nền tảng repo
M0-T01 DONE | Scaffold monorepo pnpm+Turbo, TS strict, ESLint, Prettier, Vitest, scripts `verify` | - | §2 | `pnpm verify` xanh trên repo trống
M0-T02 DONE | docker-compose Postgres16 + Testcontainers helper trong packages/testkit | T01 | §2 | test mẫu kết nối DB thật và chạy migration rỗng
M0-T03 DONE | Drizzle + migration runner + RLS helper (`withTenant(tx,tenantId)`) | T02 | §3-A3 | test: truy vấn tenant A không thấy dữ liệu tenant B
M0-T04 DONE | API Fastify khung: envelope, error mapper, health, auth stub bằng JWT + tenant context | T03 | §3-A10 | test envelope OK/ERR đúng mã
M0-T05 DONE | apps/web Next.js 15 + Tailwind + shadcn init + token Linear + fonts | T01 | §5 | build xanh, trang trống đúng token
M0-T06 DONE | CI giả lập: script `scripts/ci.sh` chạy verify + e2e smoke | T05 | §2 | script chạy thành công
M0-T07 DONE | Seed dev: 1 tenant, 2 company, 3 site, user theo vai trò | T03 | P6 | `pnpm db:seed:dev` idempotent

## M1: Kernel (metadata, lifecycle, naming, quyền, audit)
M1-T01 [DONE] | Kiểu meta DocTypeDef/DocField + sinh Zod từ metadata | M0 | §4.1 | snapshot 3 DocType mẫu; fast-check: dữ liệu sinh theo Zod luôn qua validate
M1-T02 [DONE] | Bảng tra chuyển docstatus + hàm `canTransition` | T01 | §4.2 | test từng ô ma trận (action × docstatus)
M1-T03 [DONE] | Naming counter + parser pattern + cấp số transactional | M0-T03 | §4.3 | T-NAME: 2 luồng × 50 → 100 tên liên tục, không trùng/hổng; rollback trả số
M1-T04 [DONE] | Lifecycle engine (save/submit/cancel/amend) với hook registry | T02,T03 | §4.2 | test thứ tự hook; amend đặt tên `-1`,`-2`; sửa field khi docstatus=1 bị chặn trừ allowOnSubmit
M1-T05 [DONE] | Optimistic lock (version) + Idempotency-Key middleware | T04 | §3-A7,A8 | 2 PATCH đồng thời: 1 thành công, 1 CONFLICT; POST lặp cùng key trả cùng kết quả
M1-T06 [DONE] | Child table persistence (thay theo id, idx) | T04 | §4.2 | test thêm/sửa/xóa/đổi thứ tự dòng giữ id
M1-T07 [DONE] | Permission evaluate() thuần: role, permlevel, ifOwner, user permission | T01 | §4.4 | property test ma trận ≥ 1000 mẫu; không vi phạm "không quyền thì không allowed"
M1-T08 [DONE] | Biên dịch User Permission → điều kiện SQL cho list + test RLS | T07 | §4.4 | user giới hạn site A không thấy bản ghi site B qua API list
M1-T09 [DONE] | Audit log append-only + diff + trigger chặn UPDATE/DELETE | T04 | §4.11 | sửa chứng từ sinh 1 audit với diff đúng; UPDATE audit_log bị DB từ chối
M1-T10 [DONE] | document_link + kiểm tra LINKED_DOCUMENTS khi cancel/delete | T04 | §4.2,4.10 | hủy chứng từ đang được chứng từ submitted khác tham chiếu → lỗi liệt kê dòng
M1-T11 [DONE] | List query engine: filter/sort/keyset pagination/search (pg_trgm) + điều kiện quyền | T08 | §3 | test filter AND/OR cơ bản, 100k bản ghi seed trả trang < 100ms (đo trong test integration)
M1-T12 [DONE] | Outbox + worker pg-boss | T04 | §3-A6 | event ghi cùng transaction; rollback thì không có event; worker xử lý at-least-once idempotent
M1-T13 [DONE] | Workflow state machine khai báo (state, transition, guard, role) + task inbox API | T07 | §4 (kernel) | test chuyển trạng thái hợp lệ/không hợp lệ, tự duyệt bị chặn khi cấu hình
M1-T14 [DONE] | Custom field JSONB + index biểu thức | T01 | §3-A4 | thêm field tùy biến, lọc theo nó dùng index (kiểm EXPLAIN trong test)
Parity checklist M1: copy/duplicate, rename/merge, comment/assign/share/tag, attachment, import dry-run, versioning metadata.

## M2: UI Shell kiểu Linear + Dynamic engine (làm đẹp một lần, dùng cho mọi module)
M2-T01 DONE | AppShell, Sidebar (thu gọn, ghim), Topbar, PageFade | M0-T05 | §5 | Playwright: điều hướng, thu gọn sidebar, reduced-motion tắt animation
M2-T02 DONE | CommandPalette ⌘K + ShortcutHelp + bộ phím tắt toàn cục | T01 | §5 | E2E: ⌘K mở, tìm "tạo", G+A điều hướng
M2-T03 DONE | DataList: nhóm, chip filter, Display options, chọn nhiều, keyset load | T01,M1-T11 | §5 | E2E: lọc, nhóm, sắp xếp, F5 giữ URL (nuqs); 4 trạng thái
M2-T04 DONE | PeekPanel (Space/Esc) | T03 | §5 | E2E mở/đóng bằng phím, focus trap đúng
M2-T05 DONE | DocForm từ metadata: layout section/tab, controls cơ bản, dependsOn, khóa theo docstatus | M1-T01 | §4.1,§5 | E2E tạo bản ghi từ metadata mẫu; field khóa khi docstatus=1
M2-T06 DONE | ChildGrid: sửa tại chỗ, Tab/Enter, dán từ Excel, ảo hóa | T05 | §5 | E2E dán 200 dòng, điều hướng bàn phím, tổng cột hiển thị từ server
M2-T07 DONE | Link field (autocomplete có quyền), ConfirmDialog, ActionBar theo permissions | T05 | §4.4 | E2E: nút ẩn đúng theo cờ API
M2-T08 DONE | Timeline/Comment/Attachment panel | M1-T09 | §4.11 | E2E: bình luận, đính kèm, hiện diff audit
M2-T09 DONE | Auth UI + chọn workspace/company/site | M0-T04 | §4.4 | E2E đăng nhập, đổi site, dữ liệu đổi theo
M2-T10 DONE | Design audit: 3 màn mẫu đạt checklist §8-Giao diện | T01-T09 | §5 | báo cáo kiểm toán; ảnh chụp Playwright lưu vào docs/screens/
Parity checklist M2: saved views, bulk actions, kanban/calendar view (P1), print preview, dark mode (P2).

## M3: Kế toán nền
M3-T01 DONE | Company, Fiscal Year, Currency, Exchange Rate | M1 | | CRUD + test kỳ không chồng lấp (exclusion constraint)
M3-T02 DONE | Chart of Accounts (ltree), loại tài khoản, tài khoản mặc định company, mẫu COA cấu hình | T01 | | thêm/di chuyển nhánh giữ đúng cây; không xóa tài khoản đã có GL
M3-T03 DONE | gl_entry + trigger bất biến + partition + invariant ΣDr=ΣCr tại cuối transaction | T02 | §4.5 | property test 1000 voucher ngẫu nhiên cân; vi phạm → UNBALANCED; UPDATE/DELETE bị chặn
M3-T04 DONE | Hàm `postGL(voucher, entries)` + hủy bằng bút toán đảo + round-off | T03 | §4.5 | test hủy cho tổng bằng 0; chênh 0.01 vào Round Off; 0.02 → UNBALANCED
M3-T05 DONE | Period lock + account_balance projection (cùng transaction) | T04 | §4.5 | ghi vào kỳ khóa → PERIOD_CLOSED; projection = tổng GL (test đối soát)
M3-T06 DONE | Journal Entry DocType (submittable) + controller | T04,M1-T04 | | submit sinh GL đúng; cancel đảo; lệch Nợ/Có không submit được
M3-T07 DONE | Cost Center, Accounting Dimension (cấu hình dimension động) | T02 | | GL lưu dimension; báo cáo lọc theo dimension
M3-T08 DONE | Báo cáo: General Ledger, Trial Balance (đọc projection, so sánh GL) | T05 | | TB tổng Nợ = tổng Có; GL khớp projection
M3-T09 DONE | UI: Journal Entry + COA tree + GL/TB report | M2,T06,T08 | §5 | E2E: tạo JE, ghi sổ, xem GL, hủy
M3-X1 DONE | Kiểm chứng Opening Entry + JE đa tiền tệ (parity §9) | T06 | §4.5 | is_opening, quy đổi tỷ giá, lưu số tiền nguyên tệ
M3-X2 DONE | Finance Book lọc ở Sổ cái (parity §9) | T08 | §4.5 | GL lọc finance_book, TB ghi rõ giới hạn projection
M3-X3 DONE | Budget + báo cáo chênh lệch ngân sách (P2 §9) | T07 | §4.5 | ngân sách theo tài khoản/cost center/năm, variance từ GL
M3-X4 DONE | Period Closing Voucher (parity §9) | T05,T06 | §4.5 | kết chuyển Income/Expense về Retained Earnings + khóa kỳ, idempotent
M3-X5 DONE | Link autocomplete trong lưới JE (tài khoản/center) | T09 | §5 | ChildGrid renderCell, chọn từ gợi ý server
Parity checklist M3: opening entry, multi-currency JE, finance book, budget (P2), period closing voucher.

## M4: Thuế, hóa đơn bán/mua
M4-T01 DONE | Tax engine thuần (§4.6) | M0 | §4.6 | T-TAX-1, T-TAX-2 đúng đến từng xu; property: độc lập thứ tự dòng hàng
M4-T02 DONE | Tax template + Item Tax + withholding (cấu hình) | T01 | | chọn template tự điền dòng thuế
M4-T03 DONE | Item, UoM + conversion, Item Group (ltree), Price List, Item Price | M1 | | chuyển đổi UoM chính xác; giá theo price list + ngày hiệu lực
M4-T04 DONE | Customer, Supplier, Address, Contact | M1 | |
M4-T05 DONE | Sales Invoice DocType + controller (gọi tax engine, server tính totals) | T01,T03,T04,M3 | | submit sinh GL: Dr Receivable / Cr Revenue / Cr Tax = 289.83 theo T-TAX-1
M4-T06 DONE | Purchase Invoice tương tự + GL phía mua | T05 | | GL cân; thuế đầu vào hạch toán đúng
M4-T07 DONE | Credit/Debit note (return) | T05,T06 | | trả hàng đảo đúng, outstanding giảm
M4-T08 DONE | Pricing Rule engine deterministic + explain | T03 | | test ưu tiên, xung đột, trả về lý do áp dụng
M4-T09 DONE | UI: Sales/Purchase Invoice form + list kiểu Linear | M2,T05,T06 | §5 | E2E: tạo hóa đơn nhiều dòng, xem thuế từ server, ghi sổ
Parity checklist M4: payment terms, discount (line/total), deferred revenue (P2), dunning (P2), e-invoice hook.
M4-X1 DONE | Payment Terms Template + lịch thanh toán theo đợt trên hóa đơn | M4-T05 | | tổng các đợt = grand_total, hạn theo ngày
M4-X2 DONE | E-invoice hook qua outbox khi ghi sổ hóa đơn + chặn vượt hạn mức tín dụng khách | M4-T05 | | event invoice.submitted; vượt credit limit bị chặn
M4-X3 DONE | Tự lấy giá Item Price + Pricing Rule khi dòng hàng chưa có đơn giá | M4-T08 | | rate trống → giá bảng giá sau pricing rule
M4-X4 DONE | Deferred revenue (làm ở M9-X1) | M4-T05 | | idempotent theo kỳ
M4-X5 DONE | Dunning (làm ở M9-X2) | M4-T05 | | cấp 1/2/3 idempotent

## M5: Thanh toán
M5-T01 DONE | payment_ledger_entry + outstanding | M4 | §4.8 | outstanding = Σ theo against_voucher
M5-T02 DONE | Thuật toán phân bổ tự động (due_date tăng dần) | T01 | §4.8 | T-PAY-1; property: Σphân bổ ≤ số tiền thanh toán, không vượt outstanding
M5-T03 DONE | Payment Entry DocType (receive/pay/transfer) + GL | T02,M3 | | submit/cancel cân; cancel mở lại outstanding
M5-T04 DONE | Advance/unallocated + reconcile/unreconcile | T03 | | tạm ứng phân bổ về sau; unreconcile đảo đúng
M5-T05 DONE | Chênh lệch tỷ giá khi phân bổ | T03,M3-T01 | | test 1 ví dụ đa tiền tệ có lãi/lỗ tỷ giá
M5-T06 DONE | Báo cáo AR/AP aging | T01 | | bucket 0-30/31-60/61-90/90+ khớp outstanding
M5-T07 DONE | Bank Account, Bank Transaction, import sao kê CSV, gợi ý khớp tự động | T03 | | khớp theo số tiền+ngày+tham chiếu; dry-run báo lỗi từng dòng
M5-T08 DONE | UI Payment Entry + màn phân bổ + aging | M2,T03,T06 | §5 | E2E thanh toán 250 cho 2 hóa đơn như T-PAY-1
Parity checklist M5: payment terms (M4-X1), write-off, payment request, subscription, POS payment, dunning (M4-X5 P2), deferred (M4-X4 P2).
M5-X1 DONE | Write-off + khấu trừ (withholding/deduction) trên Payment Entry | M5-T03 | §9 parity P1 | thu 90 + xóa nợ 10 hết hóa đơn 100, GL cân
M5-X2 DONE | Payment Request + tạo Payment Entry từ yêu cầu | M5-T03 | §9 parity P1 | yêu cầu → phiếu thu ghi sổ → trạng thái Đã thanh toán
M5-X3 DONE | UI phân bổ autocomplete đối tác/tài khoản + property phân bổ 1000 mẫu | M5-T08 | §9 K2/K3 | E2E chọn đối tác từ gợi ý; property 1000 mẫu

## M6: Kho
M6-T01 DONE | Warehouse (ltree), Bin, SLE schema | M4-T03 | §4.7 | RLS + constraint
M6-T02 DONE | Valuation core: moving average + FIFO (hàm thuần) | M0 | §4.7 | T-STK-1, T-STK-2; property: Σ layer value = stock_value
M6-T03 DONE | postStock() + advisory lock + chặn tồn âm | T01,T02 | §4.7 | 2 luồng đồng thời xuất cùng item không làm tồn âm
M6-T04 DONE | Repost backdated (§4.7 bước 1-5) | T03 | §4.7 | T-STK-3; property: repost(random insert order) = tính tuần tự theo thời gian
M6-T05 DONE | Stock Entry (receipt/issue/transfer/manufacture-stub) + GL | T03,M3 | | transfer giữ tổng giá trị; GL đúng
M6-T06 DONE | Purchase Receipt, Delivery Note + GL vĩnh viễn | T05 | | Dr Stock/Cr SRBNB; Dr COGS/Cr Stock theo giá vốn thực
M6-T07 DONE | Serial & Batch (bundle), FEFO | T03 | | xuất theo hạn dùng sớm nhất; serial không xuất 2 lần
M6-T08 DONE | Stock Reconciliation | T03 | | điều chỉnh về số đếm, giá trị theo tham số
M6-T09 DONE | Reorder + Material Request tự động + projected qty | T03 | | job tạo MR khi dưới mức đặt hàng; idempotent
M6-T10 DONE | Báo cáo: Stock Balance, Stock Ledger, Ageing | T03 | | khớp tổng SLE
M6-T11 DONE | UI kho: Stock Entry, Bin view, báo cáo | M2,T05,T10 | §5 | E2E nhập 2 lô giá khác nhau, xuất, xem giá vốn
Parity checklist M6: landed cost voucher CÓ (X1), pick list CÓ (X2), putaway CÓ (X2), in-transit CÓ (X3), reservation CÓ (X3), quality inspection CÓ (X4).
M6-X1 DONE | Landed Cost Voucher phân bổ chi phí vào giá nhập + revalue/repost | T06 | §9 parity P1 | phân bổ theo giá trị, COGS/tồn điều chỉnh đúng
M6-X2 DONE | Pick list FEFO/serial + putaway rule gợi ý kho | T07 | §9 parity P1 | gợi ý đúng lô/kho
M6-X3 DONE | Stock reservation + in-transit transfer hai bước | T05,T09 | §9 parity P1 | projected trừ reserved, tồn transit tách kho đích
M6-X4 DONE | Quality Inspection chặn nhập khi chưa đạt | T06 | §9 parity P1 | PR bị chặn nếu QI chưa Accepted

## M7: Mua/Bán đầy đủ + mapping
M7-T01 DONE | document mapper + status updater (§4.10) | M1-T10 | §4.10 | per_delivered/per_billed cập nhật đúng; vượt allowance bị chặn
M7-T02 DONE | Quotation → Sales Order | T01 | | map đúng dòng, qty còn lại
M7-T03 DONE | Sales Order → Delivery Note → Sales Invoice (chuỗi) | T02,M6-T06,M4-T05 | | giao 1 phần, bill 1 phần; cancel DN cập nhật ngược
M7-T04 DONE | RFQ/Supplier Quotation → Purchase Order → Receipt → Invoice | T01,M6-T06,M4-T06 | | tương tự phía mua
M7-T05 DONE | Credit limit khách hàng, tồn khả dụng khi tạo SO | T03 | | vượt hạn mức → cảnh báo/chặn theo cấu hình
M7-T06 DONE | Workflow phê duyệt mẫu cho PO theo giá trị | M1-T13,T04 | | PO > ngưỡng cần duyệt; tự duyệt bị chặn
M7-T07 DONE | UI: nút "Tạo từ…" (Create menu), thanh tiến độ giao/bill, sơ đồ liên kết chứng từ | M2,T03,T04 | §5 | E2E toàn chuỗi SO→DN→SI
M7-T08 DONE | Kịch bản E2E đầu-cuối: mua → nhập kho → bán → thu tiền → xem GL/TB/Stock | T07 | | giá vốn, lãi gộp, công nợ đều khớp tính tay

Parity checklist M7 (§9): Quotation/SO/RFQ/SQ/PO/mapping/reservation/credit/approval/UI chuỗi CÓ;
THIẾU: POS P1 → M7-X1, CRM Lead/Opportunity P1 → M7-X2, dropship đầu-cuối P1 → M7-X3,
blanket order P2, inter-company P2, sales return từ DN P2 (credit note M4 đã có).
M7-X1 DONE | POS Profile/Invoice + đóng ca (parity §9) | T03 | | bán tại quầy: GL+kho+thu tiền, đóng ca đối soát tiền mặt
M7-X2 DONE | CRM Lead/Opportunity → Quotation (parity §9) | T02 | | chuyển đổi lead, cơ hội thành báo giá
M7-X3 DONE | Dropship đầu-cuối SO→PO→PI/DN/SI (parity §9) | T03,T04 | | không qua kho, lãi gộp đúng

## M8: Tài sản
M8-T01 DONE | Asset Category, Asset DocType + vòng đời (draft → submitted → in_use → disposed) | M3,M4 | §4.9 | submit ghi nhận tài sản (Dr Fixed Asset / Cr Payable hoặc từ Purchase Invoice)
M8-T02 DONE | Depreciation engine thuần | M0 | §4.9 | T-DEP-1/2/3; property: Σ=cost-salvage, NBV≥salvage
M8-T03 DONE | Depreciation schedule + job post idempotent | T02,M3 | §4.9 | chạy 2 lần không nhân đôi; JE đúng
M8-T04 DONE | Asset Movement (điều chuyển site/người giữ) + ledger sự kiện | T01 | | lịch sử không sửa được; quyền theo site
M8-T05 DONE | Asset Maintenance, Repair, Value Adjustment | T01,T03 | | sửa chữa vốn hóa điều chỉnh lịch khấu hao đúng
M8-T06 DONE | Thanh lý/bán tài sản + lãi/lỗ | T03 | §4.9 | JE cân; lãi/lỗ đúng ví dụ tính tay
M8-T07 DONE | UI Tài sản (list/detail/timeline/schedule), kiểm kê tài sản (Asset Stocktake) | M2,T01-T06 | §5 | E2E mua → khấu hao → thanh lý
M8-T08 DONE | Phiếu bàn giao tài sản (child table, ký xác nhận) | T04 | | docstatus hoạt động; sinh Asset Movement khi submit

## M9: Báo cáo tài chính, in ấn, import/export
M9-T01 DONE | P&L, Balance Sheet, Cash Flow (từ projection) | M3-T08 | | BS cân; P&L khớp GL; đối soát tự động
M9-T02 DONE | Report builder cơ bản (chọn cột, filter, group by, lưu view) | M2-T03 DONE | | lưu và mở lại view; export CSV
M9-T03 DONE | Print format + PDF (Playwright) với template theo DocType | M2 | | PDF hóa đơn đúng số; letterhead theo company
M9-T04 DONE | Data import (CSV/XLSX) dry-run + báo lỗi từng dòng + COPY batch | M1 | | 50k dòng import < 60s; dòng lỗi không làm hỏng dòng đúng
M9-T05 DONE | Dashboard/Number card/Chart theo vai trò | M2 | | số liệu từ API; không mock

## M10: Nền tảng vận hành, AI, hoàn thiện
M10-T01 DONE | Auth đầy đủ: 2FA, API key, rate limit, webhook HMAC | M0-T04 | |
M10-T02 DONE | Notification (in-app + email queue), assignment, mention | M1-T12 | |
M10-T03 DONE | Global search (tsvector theo tenant + quyền) | M1-T11 | | kết quả không lộ bản ghi ngoài quyền
M10-T04 DONE | AI Copilot: chỉ đọc/soạn, giải thích lỗi, NL → filter | M2 | | không gọi mutation; lỗi API hiển thị ErrorState, không bịa
M10-T05 DONE | Quan sát: OpenTelemetry, audit đăng nhập, healthcheck, backup/restore script | M0 | |
M10-T06 DONE | Localization VN: mẫu COA cấu hình, định dạng, hóa đơn điện tử hook [CẦN KẾ TOÁN XÁC NHẬN] | M3,M4 | |
M10-T07 DONE | Tải & hiệu năng: kịch bản k6 1M GL entry, 100 user | all | | p95 list < 300ms, post voucher < 200ms
M10-T08 DONE | Bảo mật: rà RLS, quyền, OWASP checklist, test fuzz API | all | |
M10-X1 DONE | UI hộp thư: chuông badge chưa đọc + trang inbox (tách từ M10-T02 theo §6) | M10-T02 | §5 | badge/list thật từ API, 4 trạng thái, 0 mock
M10-X2 DONE | Nối global search vào ⌘K (tách từ M10-T03 theo §6) | M10-T03 | §5 | gõ ≥2 ký tự hiện bản ghi thật, bấm mở chứng từ
M10-X5 DONE | Tối ưu general-ledger report theo tài khoản+index (kiểm toán cuối P1) | M10-T07 | §9 | không sort toàn bộ GL trước LIMIT
M10-X6 DONE | UI cấu hình localization VN (kiểm toán cuối P1) | M10-T06 | §5 | chọn mẫu COA, cấu hình provider, danh sách phát hành, cảnh báo kế toán xác nhận
M10-X4 DONE | Object storage đính kèm đĩa local/S3, upload/download kiểm quyền+tenant (tách từ M10-T05 theo §6) | M10-T05 | §4.11 | chéo tenant không tải được, giới hạn loại/kích thước
M10-X3 DONE | UI panel Hỏi AI (tách từ M10-T04 theo §6) | M10-T04 | §5 | hỏi tiếng Việt, kết quả thật, tóm tắt, ErrorState

## Task bổ sung từ kiểm toán M0 (§9)
M0-X1 DONE | OpenAPI sinh từ Zod cho API khung (GET /openapi.json) | M0-T04 | §2 | test: /openapi.json chứa /health và /me, schema envelope
M0-X2 DONE | README + .env.example hướng dẫn chạy dev/verify/ci | M0 | §2 | file tồn tại, lệnh khớp package.json
M1-X1 DONE | Copy/duplicate + rename/merge chứng từ | M1-T04 | §9 parity | copy bỏ noCopy, tên mới; rename chặn trùng; merge chuyển link
M1-X2 [DONE] | Comment/assign/share/tag/attachment | M1-T09 | §4.11,§9 | CRUD + RLS + audit
M1-X3 [DONE] | Import dry-run + versioning metadata | M1-T01 | §9 | dry-run báo lỗi từng dòng không ghi; hash metadata đổi khi def đổi
M8-X1 DONE | Khấu hao theo cost center + báo cáo bảo trì đến hạn (parity §9) | M8-T03 | §9 | JE khấu hao có cost_center; API maintenance due
M8-X2 DONE | Test RLS chéo tenant tài sản + lịch (parity §9) | M8-T01 | §9 | tenant B không thấy asset_record/schedule của A
M9-X1 DONE | Deferred revenue: lịch phân bổ + ghi nhận doanh thu theo kỳ (M4-X4) | M9-T01 | §9 | setup Dr5110/Cr3380, ghi nhận Dr3380/Cr5110 idempotent
M9-X2 DONE | Dunning: nhắc nợ quá hạn theo cấp, idempotent (M4-X5) | M5-T06 | §9 | quá hạn sinh nhắc nợ cấp 1/2/3 không trùng
M9-X3 DONE | Báo cáo so sánh kỳ trước P&L/BS | M9-T01 | §9 | cột kỳ trước + chênh lệch server tính
