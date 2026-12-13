# AGENTS.md: Hệ điều hành doanh nghiệp thế hệ mới (ERP lõi kiểu ERPNext/Frappe, UI kiểu Linear)

Đọc toàn bộ file này ở ĐẦU MỖI PHIÊN, sau đó đọc STATE.md và TASKS.md.
Mọi prompt của người dùng đều ngầm hiểu mở đầu bằng: "Đọc kỹ AGENTS.md trước khi làm."

## 0. SỨ MỆNH
Xây một ERP SaaS đa tenant có nghiệp vụ tương đương lõi ERPNext:
DocType metadata, vòng đời chứng từ (Draft/Submitted/Cancelled/Amend),
naming series, phân quyền sâu, workflow, sổ cái kế toán, sổ cái kho,
thuế, thanh toán, mua/bán, tài sản và khấu hao.
Công nghệ 2025, thuật toán chặt hơn, giao diện phong cách Linear:
nhanh, phẳng, ưu tiên bàn phím, mật độ cao, hiệu ứng ngắn.
Không copy mã Frappe/ERPNext. Nghiệp vụ được mô tả trong file này và
TASKS.md đã đủ để làm; không có thì ghi câu hỏi vào STATE.md, không đoán.

## 1. NGUYÊN TẮC TỐI THƯỢNG (vi phạm = làm lại)
P1. Backend là nguồn sự thật. Frontend không tính tiền, thuế, tồn kho, quyền.
P2. Sổ cái (GL, Stock, Payment) là append-only. Cấm UPDATE/DELETE bản ghi ledger.
    Hủy chứng từ = ghi bút toán đảo. Số dư/tồn là bản chiếu (projection).
P3. Tiền và số lượng: NUMERIC trong Postgres, kiểu `Decimal` (decimal.js) trong TS.
    CẤM `number` cho tiền/số lượng trong domain; trên API là chuỗi decimal.
P4. Mọi thao tác ghi nghiệp vụ nằm trong MỘT transaction DB; ledger và chứng từ
    cùng commit hoặc cùng rollback.
P5. Mọi bảng có `tenant_id` + RLS. Không truy vấn nào thiếu tenant.
P6. Không mock data, không dữ liệu giả trong UI hay service. Seed chỉ nằm trong
    `packages/db/seed/` và chỉ dùng cho dev/test.
P7. Test là trọng tài. Không có test pass thì không có "xong". Không bao giờ
    sửa test cho khớp code; chỉ sửa test khi test vector trong spec được chứng
    minh sai, và phải ghi DECISIONS.md.
P8. Không cài thư viện ngoài danh sách ở mục 2 mà không ghi ADR trong DECISIONS.md.
P9. Không placeholder, không `// TODO`, không `throw new Error("not implemented")`
    trong code đã đánh dấu DONE.
P10. Không chắc thì ghi câu hỏi vào STATE.md mục "Câu hỏi cho người", chọn phương án
     an toàn nhất, ghi DECISIONS.md, rồi đi tiếp. Không dừng cả dự án vì một câu hỏi.

## 2. STACK KHÓA
Monorepo pnpm + Turborepo:
```
apps/web        Next.js 15 (App Router), React 19
apps/api        Fastify 5 + Zod (REST, OpenAPI sinh từ Zod)
packages/core   Domain thuần TS (không import DB, HTTP, React): lifecycle,
                naming, permission policy, tax, valuation, depreciation, allocation
packages/db     Drizzle ORM + migration SQL + RLS + seed dev
packages/meta   Định nghĩa DocType (TS object) + sinh Zod + sinh cấu hình UI
packages/ui     shadcn/ui (new-york, zinc) + design tokens + component dùng chung
packages/testkit  Factory dữ liệu test, helper Testcontainers
```
Ngôn ngữ: TypeScript 5 strict, noUncheckedIndexedAccess, cấm any/@ts-ignore.
DB: PostgreSQL 16 (ltree, pg_trgm, uuid, RLS, advisory lock).
Job: pg-boss. Cache: Redis (tùy chọn, chưa cần ở M0-M5).
Frontend: Tailwind, shadcn/ui, TanStack Table + Query, react-hook-form + zod,
nuqs, cmdk, sonner, lucide-react, framer-motion (chỉ qua wrapper), date-fns.
Test: Vitest, fast-check (property-based), Testcontainers (Postgres thật),
Playwright (E2E). Không dùng SQLite hay mock DB cho test nghiệp vụ.
CẤM: axios, Redux/Zustand cho server data, CSS module, styled-components,
thẻ HTML thô cho input/button/table, Ant Design/MUI, ORM khác.

Lệnh bắt buộc tồn tại (tạo ở M0-T01):
`pnpm verify` = typecheck + lint + test (unit+integration) + build.
`pnpm test:e2e` = Playwright.
`pnpm db:migrate`, `pnpm db:seed:dev`, `pnpm dev`.

## 3. QUYẾT ĐỊNH KIẾN TRÚC ĐÃ CHỐT (ADR rút gọn)
A1. Modular monolith. Mỗi module = thư mục độc lập trong core/db/api, chỉ gọi
    nhau qua interface công khai (index.ts) hoặc domain event.
A2. Code-first schema: bảng viết bằng Drizzle; DocType metadata mô tả field cho
    UI/validation. Có test đối chiếu: mọi field metadata phải có cột tương ứng.
A3. Multi-tenant bằng RLS (cột tenant_id, `SET LOCAL app.tenant_id`), không tách schema.
A4. Custom field = cột JSONB `custom` + index biểu thức khi được đánh dấu searchable.
A5. Cây (account, warehouse, item group, cost center) dùng ltree.
A6. Sự kiện: Transactional Outbox (bảng `outbox`), job nền đọc outbox. Hook
    "chắc chắn" (ledger) chạy đồng bộ trong transaction; hook "mềm" (thông báo,
    projection nặng, email) chạy qua outbox.
A7. Đồng thời: optimistic lock bằng `version` (int) + header If-Match;
    khóa pessimistic chỉ cho counter (naming) và (item, warehouse) khi post stock.
A8. Idempotency: mọi POST ghi nhận `Idempotency-Key`, lưu kết quả 24h.
A9. Soft-delete chỉ cho danh mục (master data); chứng từ không xóa khi docstatus>=1.
A10. API envelope: ok/data/meta hoặc ok:false/error{code,message,fields}.
     code: VALIDATION | FORBIDDEN | UNAUTHORIZED | NOT_FOUND | CONFLICT |
     DOCSTATUS_INVALID | PERIOD_CLOSED | INSUFFICIENT_STOCK | UNBALANCED |
     LINKED_DOCUMENTS | RATE_LIMITED | INTERNAL.

## 4. NGHIỆP VỤ LÕI (đặc tả để cài đặt; không cần đọc Frappe)

### 4.1 Metadata DocType (packages/meta)
```ts
type FieldType = "Data"|"Text"|"Int"|"Decimal"|"Currency"|"Percent"|"Date"|
 "Datetime"|"Select"|"Check"|"Link"|"DynamicLink"|"Table"|"Attach"|"Code";
interface DocField { fieldname; label; fieldtype; reqd?; unique?; readOnly?;
 hidden?; options?; default?; dependsOn?; mandatoryDependsOn?; fetchFrom?;
 inListView?; inStandardFilter?; allowOnSubmit?; noCopy?; setOnlyOnce?;
 precision?; permlevel?: number }
interface DocTypeDef { name; module; isSubmittable; isChild?; isTree?; isSingle?;
 namingRule: {kind:"series"; pattern:"SINV-{YYYY}-{#####}"} | {kind:"field";field} | {kind:"uuid"};
 titleField; sortField; searchFields; fields: DocField[];
 permissions: {role; permlevel; read; write; create; delete; submit; cancel; amend;
 report; export; print; share; ifOwner}[]; controller: string }
```
Từ một DocTypeDef phải sinh được: Zod schema, cấu hình cột list, layout form,
danh sách filter chuẩn. Có test snapshot cho 3 DocType mẫu.

### 4.2 Vòng đời chứng từ (docstatus 0/1/2)
Save (docstatus=0): before_validate → validate → before_save → persist → on_update → after_save(outbox).
Submit (0→1): kiểm quyền submit → validate → before_submit → khóa → persist docstatus=1
 → on_submit (ghi ledger CÙNG transaction) → after_submit(outbox).
Cancel (1→2): kiểm quyền cancel → before_cancel → kiểm tra chứng từ khác đang tham chiếu
 (document_links trỏ tới, docstatus=1) → nếu có: lỗi LINKED_DOCUMENTS kèm danh sách
 → ghi bút toán đảo cho mọi ledger entry của voucher → docstatus=2 → on_cancel.
Amend (chỉ từ docstatus=2): tạo bản nháp mới sao chép (bỏ field noCopy),
 `amended_from` = tên bản cũ, tên mới = tên gốc + "-1", "-2"... (tăng dần).
Sửa khi docstatus=1: chỉ field `allowOnSubmit`. Mọi field khác bị từ chối: DOCSTATUS_INVALID.
Child table: lưu cùng transaction; có `idx` thứ tự dòng; thay thế theo id (không xóa-tạo lại mù quáng).
Optimistic lock: UPDATE ... WHERE version=:v; 0 dòng → CONFLICT.
Bảng chuyển trạng thái phải được cài thành bảng tra cứu duy nhất, có test cho từng ô.

### 4.3 Naming series
Pattern token: {YYYY} {YY} {MM} {#####}(độ rộng = số dấu #) {COMPANY_ABBR}.
Bảng `naming_counter(tenant_id, series_key, current)`; series_key = pattern đã thay token
cố định (không gồm phần số). Cấp số:
`INSERT ... ON CONFLICT (tenant_id,series_key) DO UPDATE SET current=naming_counter.current+1 RETURNING current`
chạy trong CÙNG transaction với insert chứng từ → rollback thì số được trả lại (không lỗ hổng).
Test vector: 2 song song 50 lần → 100 tên duy nhất liên tục 00001..00100, không trùng, không hổng.
Reset theo năm là hệ quả của token {YYYY} nằm trong series_key.

### 4.4 Phân quyền
Lớp 1 Role-permission theo (doctype, role, permlevel) → cờ read/write/create/delete/submit/cancel/amend...
Lớp 2 User Permission: user bị giới hạn theo giá trị Link (company, site, warehouse, cost_center...).
 Với list: sinh điều kiện WHERE `field = ANY(:allowed)` cho mọi field Link tương ứng; bản ghi có giá
 trị NULL ở field đó vẫn thấy được (tùy cờ `applyToEmpty`, mặc định true).
Lớp 3 ifOwner: chỉ bản ghi do user tạo.
Lớp 4 Field-level theo permlevel: field permlevel>0 bị ẩn/readonly nếu không có quyền ở level đó.
API trả `permissions` theo từng bản ghi (can_read, can_write, can_submit, can_cancel,
can_amend, can_delete) + meta.permissions cho collection (can_create).
Hàm thuần: `evaluate(user, doctype, doc, action) → {allowed, reason}`; có test ma trận
role × action × docstatus × ifOwner × userPermission (property-based).

### 4.5 Sổ cái chung (GL)
Bảng `gl_entry`: id, tenant_id, company_id, posting_date, account_id, party_type, party_id,
cost_center_id, debit NUMERIC(18,4), credit NUMERIC(18,4), debit_in_account_currency,
credit_in_account_currency, account_currency, voucher_type, voucher_id, voucher_line_id,
against, remarks, is_cancelled bool, reverses_entry_id, created_at. Partition theo posting_date (năm).
Invariant (có property test và CHECK/constraint trigger ở cuối transaction):
 I1. Σdebit = Σcredit trên mỗi (voucher_type, voucher_id) tại thời điểm commit.
 I2. Mỗi entry hoặc debit>0 hoặc credit>0, không cả hai.
 I3. posting_date không nằm trong kỳ đã khóa (period_lock) → PERIOD_CLOSED.
 I4. Không UPDATE/DELETE (trigger chặn).
Hủy: với mỗi entry gốc tạo entry đảo (debit↔credit), `reverses_entry_id`, cùng posting_date hủy;
 đánh dấu is_cancelled cho cả hai (qua bảng phụ, không sửa entry gốc: dùng cột bảng
 `gl_entry_status` hoặc view).
Làm tròn chênh lệch nhỏ: nếu |Σdebit-Σcredit| ≤ 0.01 → thêm dòng vào tài khoản "Round Off"
 của company; lớn hơn → UNBALANCED.
Số dư: bảng `account_balance(tenant, company, account, period(YYYY-MM), debit, credit)`
 cập nhật cùng transaction (UPSERT cộng dồn). Báo cáo đọc projection, đối soát với GL bằng test.

### 4.6 Thuế và tổng (hàm thuần, packages/core/tax)
Dòng thuế có `charge_type`: ON_NET_TOTAL | ON_PREVIOUS_ROW_AMOUNT | ON_PREVIOUS_ROW_TOTAL |
ACTUAL, `rate`, `row_id` (tham chiếu), `included_in_print_rate`(inclusive), `add_deduct`.
Thuật toán:
 1. amount_i = round(qty_i × rate_i, p); net_total = Σ amount_i (sau chiết khấu dòng).
 2. Chiết khấu tổng (nếu có) phân bổ theo tỷ lệ amount_i, dòng cuối nhận phần dư.
 3. Duyệt dòng thuế theo thứ tự idx:
    ON_NET_TOTAL: tax = round(net_total × rate/100, p)
    ON_PREVIOUS_ROW_AMOUNT: tax = round(tax_row[ref].amount × rate/100, p)
    ON_PREVIOUS_ROW_TOTAL: tax = round(tax_row[ref].cumulative_total × rate/100, p)
    ACTUAL: tax = giá trị nhập, phân bổ theo net amount từng dòng hàng.
    cumulative_total = net_total + Σtax các dòng thuế tới dòng này (có dấu theo add_deduct).
 4. Inclusive: giá nhập đã gồm thuế → net = gross / (1 + Σrate/100) (một cấp), tax = gross - net;
    nhiều cấp dùng giải lần lượt từ dòng cuối về đầu.
 5. grand_total = net_total + Σtax; rounded_total theo quy tắc làm tròn của tiền tệ.
 Quy tắc làm tròn: ROUND_HALF_UP, tại từng dòng tiền, theo precision của tiền tệ.
Test vector T-TAX-1:
 items: (2×100.00=200.00), (1×50.50=50.50) → net_total=250.50
 row1 ON_NET_TOTAL 10% = 25.05, cumulative 275.55
 row2 ON_PREVIOUS_ROW_TOTAL(ref row1) 5% = 275.55×0.05=13.7775 → 13.78
 row3 ON_PREVIOUS_ROW_AMOUNT(ref row1) 2% = 25.05×0.02=0.501 → 0.50
 grand_total = 250.50+25.05+13.78+0.50 = 289.83
Test vector T-TAX-2 (inclusive): đơn giá gồm thuế 110.00, qty 1, thuế 10% inclusive → net 100.00, tax 10.00, total 110.00.
Property test: grand_total độc lập với thứ tự các dòng hàng; Σ phân bổ thuế theo dòng = tổng dòng thuế.

### 4.7 Sổ cái kho và định giá
`stock_ledger_entry`: id, tenant, company, item_id, warehouse_id, posting_datetime (+ tie-break
 `creation_seq`), actual_qty (±), incoming_rate, valuation_rate (sau giao dịch), qty_after_transaction,
 stock_value (sau giao dịch), stock_value_difference, voucher_type, voucher_id, batch_id, serial_ids.
`bin(item, warehouse)`: actual_qty, stock_value, valuation_rate = projection, cập nhật cùng transaction.
Khóa: `pg_advisory_xact_lock(hash(tenant,item,warehouse))` khi post.
Phương pháp: MOVING_AVERAGE và FIFO (cấu hình theo item).
Moving average khi nhập: new_value = old_value + qty×rate; new_qty = old_qty + qty; rate = new_value/new_qty.
 Khi xuất: giá xuất = valuation_rate hiện tại; value giảm qty×rate; nếu qty về 0 thì value về 0.
FIFO: giữ `stock_layer(item,warehouse,remaining_qty,rate,receipt_ledger_id)`; xuất lấy từ layer cũ nhất.
Cho phép tồn âm chỉ khi cấu hình; mặc định chặn: INSUFFICIENT_STOCK.
Test vector T-STK-1 (moving average):
 nhập 10@100 → qty10 value1000 rate100
 nhập 10@120 → qty20 value2200 rate110
 xuất 5 → cost 550 → qty15 value1650 rate110
 nhập 5@130 → qty20 value2300 rate115
Test vector T-STK-2 (FIFO): layers [10@100, 10@120]; xuất 15 → cost = 10×100+5×120 = 1600; còn 5@120 = 600.
Nhập lùi ngày (backdated) — thuật toán repost:
 1. Chèn entry mới theo (posting_datetime, creation_seq).
 2. Lấy trạng thái ngay trước entry; xử lý tuần tự mọi entry của (item,warehouse) từ điểm chèn trở đi,
    tính lại valuation_rate/qty_after/stock_value; với entry xuất, giá xuất đổi → ghi chênh lệch.
 3. Với mỗi entry xuất có giá đổi: sinh bút toán GL điều chỉnh (COGS ↔ Stock in Hand) bằng
    cặp entry mới ghi ngày gốc của chứng từ xuất (hoặc ngày hiện hành nếu kỳ đã khóa); không sửa entry cũ.
 4. Nếu bất kỳ điểm nào qty_after < 0 và không cho phép âm → rollback toàn bộ, INSUFFICIENT_STOCK.
 5. Chạy trong một transaction; nếu số entry bị ảnh hưởng > 500, chuyển sang job nền, chứng từ ở trạng thái
    "reposting" và UI hiển thị banner.
Test vector T-STK-3: day1 nhập 10@100; day3 xuất 5 (cost 500); sau đó nhập lùi day2 10@120.
 Kết quả: day2 qty20 rate110; day3 xuất 5 cost 550; chênh lệch +50 được ghi vào COGS; qty cuối 15 value 1650.
Bút toán Purchase Receipt (có kế toán kho vĩnh viễn): Dr Stock In Hand / Cr Stock Received But Not Billed.
Delivery Note: Dr COGS / Cr Stock In Hand theo giá vốn thực tế từ ledger.

### 4.8 Thanh toán và phân bổ
`payment_ledger_entry`: party, voucher (hóa đơn hoặc thanh toán), against_voucher, amount (±), due_date, posting_date.
Outstanding(hóa đơn) = Σ amount theo against_voucher.
Phân bổ tự động: sắp hóa đơn theo due_date tăng dần (rồi posting_date), lần lượt trừ.
 Test T-PAY-1: HĐ A 100 (due ngày 5), HĐ B 200 (due ngày 10); thanh toán 250 → A=100 (hết nợ),
 B=150 (còn 50). Thanh toán dư → ghi thành tạm ứng (unallocated), cho phép phân bổ về sau.
Hủy thanh toán → ghi đảo ledger; hóa đơn mở lại outstanding. Có thể unreconcile từng phần.
Đa tiền tệ: chênh lệch tỷ giá khi phân bổ ghi vào tài khoản Exchange Gain/Loss.

### 4.9 Khấu hao tài sản (hàm thuần, packages/core/depreciation)
Input: cost, salvage, useful_life_months, start_date, method (STRAIGHT_LINE|DECLINING_BALANCE), rate, precision.
STRAIGHT_LINE: mỗi tháng = (cost-salvage)/life, làm tròn precision; dòng cuối = phần còn lại
 để tổng = cost-salvage đúng tuyệt đối.
DECLINING_BALANCE: kỳ k = round(NBV_{k-1} × rate), không để NBV < salvage (kỳ cuối bị chặn).
Lịch khấu hao sinh ra cố định; mỗi dòng có trạng thái pending/posted; job hàng ngày post các dòng đến hạn
 (idempotent theo (asset, schedule_row)), mỗi dòng sinh JE: Dr Depreciation Expense / Cr Accumulated Depreciation.
Thanh lý: ghi dòng khấu hao đến ngày bán (prorata theo ngày), rồi Dr Accumulated Dep + Dr Cash/Receivable,
 Cr Asset, chênh lệch → Gain/Loss on Disposal.
Test T-DEP-1: cost 12,000,000, salvage 1,200,000, 36 tháng → 300,000/tháng, tổng 10,800,000.
Test T-DEP-2: cost 1,000.00, salvage 0, 3 tháng → 333.33, 333.33, 333.34.
Test T-DEP-3: cost 10,000, rate 20%/năm (kỳ = năm) → 2000, 1600, 1280, ...
Property: Σ lịch = cost - salvage; NBV không bao giờ < salvage; chạy job 2 lần không nhân đôi.

### 4.10 Document mapping và cập nhật tiến độ
Bảng `document_link(from_doctype,from_id,from_line_id,to_doctype,to_id,to_line_id,qty,amount)`.
Tạo chứng từ từ chứng từ nguồn (SO→DN→SI, PO→PR→PI) bằng `mapDocument(source, targetType)`: copy field theo bảng ánh xạ,
 mỗi dòng giữ tham chiếu nguồn, số lượng mặc định = còn lại chưa xử lý.
Khi submit/cancel chứng từ đích: cập nhật `per_delivered/per_billed/per_received` của nguồn trong cùng transaction.
Chặn vượt: qty xử lý ≤ qty nguồn × (1 + allowance%) → lỗi VALIDATION. Allowance cấu hình theo tenant.

### 4.11 Audit
Mọi thay đổi chứng từ ghi `audit_log` (append-only): who, when, ip, action, diff JSON (trường cũ/mới).
Comment, assignment, attachment là bảng riêng gắn (doctype,id).

## 5. GIAO DIỆN PHONG CÁCH LINEAR (khóa cứng)
Nguyên tắc: nhanh, phẳng, mật độ cao, bàn phím trước chuột, ít viền, nhiều khoảng thở có chủ đích.
Token (light là mặc định, dark khai báo bằng CSS variables):
 bg #FFFFFF; surface-subtle #FAFAFB; sidebar #F7F7F8; border #ECECEE; border-strong #DCDCE0;
 text #1B1B1F; text-muted #6B6F76; accent #5E6AD2; accent-hover #4F5BC2; accent-soft #EEF0FF;
 success #1F9D55; warning #B7791F; danger #D64545.
Font Inter (feature-settings 'cv11','ss03'), nền 13px, tiêu đề 15-18px weight 600, tracking -0.01em; mono = Geist Mono cho mã/số.
Radius: control 6px, card/popover 10px. Shadow chỉ cho popover/dialog: 0 8px 24px rgba(0,0,0,.08).
Chiều cao: row bảng 36px (compact 28px bật được), topbar 48px, sidebar 232px (thu gọn 56px).
Layout:
 - Sidebar: workspace switcher, Inbox, My tasks, nhóm module theo vai trò (có thể ghim/ẩn), badge số.
 - Trang danh sách kiểu Linear: nhóm theo trường (Status/Party/Ngày), header nhóm có đếm, hàng không kẻ ô, hover nền subtle,
   chọn nhiều bằng checkbox ẩn hiện khi hover, thanh Filter dạng chip (+ Filter), nút Display (nhóm/sắp xếp/cột).
 - Peek panel: nhấn Space trên một hàng → panel phải xem nhanh chứng từ; Enter mở trang đầy đủ; Esc đóng.
 - Trang chứng từ: bố cục 2 cột — trái nội dung (section gập được, bảng con), phải thuộc tính/metadata/liên kết/timeline.
   Thanh trạng thái trên cùng hiển thị vòng đời: Nháp → Đã ghi sổ → Đã hủy dạng stepper nhỏ.
   Action bar theo docstatus + cờ permissions. Autosave nháp (debounce 1.5s, chỉ docstatus 0), chỉ báo "Đã lưu".
 - Bảng con (grid): sửa tại chỗ, Tab/Enter di chuyển ô, dán nhiều dòng từ Excel/Sheets, thêm dòng bằng phím Enter ở dòng cuối,
   ảo hóa khi > 100 dòng, tổng cột ở chân bảng (hiển thị giá trị server trả).
 - Command palette ⌘K: điều hướng, tạo mới theo DocType, tìm bản ghi (global search), hành động trên bản ghi hiện tại, "Hỏi AI".
 - Phím tắt: G rồi A (tới Tài sản), C tạo mới, J/K lên xuống, Enter mở, Space peek, E sửa, ⌘S lưu,
   ⌘Enter ghi sổ (có hộp xác nhận), ? hiện bảng phím tắt, / focus tìm kiếm.
 - Toast góc dưới phải; lỗi nghiệp vụ hiển thị inline ở field/Alert, không chỉ toast.
 - Empty state: icon lucide trong khối bo tròn, 1 câu, 1 CTA. Skeleton giữ đúng khung (không spinner toàn trang).
Motion (qua wrapper, tôn trọng prefers-reduced-motion): fade+translateY 4px 160ms khi đổi route;
 popover/dialog scale .98→1 + fade 140ms; panel trượt 220ms ease-out cubic-bezier(.16,1,.3,1);
 hover/transition màu 100ms; cấm bounce, parallax, hiệu ứng nền, animate từng hàng bảng.
Badge trạng thái: chấm màu 8px + nhãn (kiểu Linear), không nền đậm.
 Nháp=xám, Đã ghi sổ=xanh lá, Đã hủy=đỏ, Chờ duyệt=vàng, Đang xử lý=accent.
Copy: tiếng Việt có dấu, thuật ngữ: Nháp / Đã ghi sổ / Đã hủy / Sửa đổi (Amend) / Công ty / Chi nhánh / Kho.
Component dùng chung bắt buộc có (M2): AppShell, Sidebar, Topbar, CommandPalette, PageHeader, DataList (nhóm+chip filter+display),
 PeekPanel, DocForm (từ metadata), ChildGrid, StatusDot, EmptyState, ErrorState, DataSkeleton, ConfirmDialog, ShortcutHelp.
Mọi màn có đủ 4 trạng thái: loading skeleton / error + Thử lại / empty + CTA / data.

## 6. CẤU TRÚC MODULE (áp cho mọi module nghiệp vụ)
```
packages/core/src/<module>/        thuật toán thuần + *.test.ts
packages/db/src/schema/<module>.ts bảng + RLS + migration
packages/meta/src/doctypes/<module>/*.ts  định nghĩa DocType
apps/api/src/modules/<module>/     routes + service (transaction) + controller hooks
apps/web/src/features/<module>/    page mỏng, dùng DocForm/DataList từ packages/ui
```
Một task chỉ chạm ≤ 6 file; vượt thì tách task. File ≤ 300 dòng (trừ file test/migration).

## 7. GIAO THỨC VÒNG LẶP TỰ CHẠY
Bắt đầu phiên: đọc AGENTS.md → STATE.md → TASKS.md. Chạy `pnpm verify` để biết hiện trạng xanh hay đỏ.
Nếu đỏ từ trước: sửa cho xanh TRƯỚC khi làm task mới (ghi vào STATE.md).

Vòng lặp mỗi task (không bỏ bước):
 L1 CHỌN: task TODO đầu tiên có mọi phụ thuộc DONE. Đánh dấu DOING.
 L2 ĐỌC: chỉ đọc mục AGENTS.md mà task trỏ tới và file code liên quan. Không đọc lan man.
 L3 KẾ HOẠCH: viết ≤10 dòng vào STATE.md (file sẽ tạo/sửa, test sẽ viết).
 L4 TEST TRƯỚC: viết test từ test vector/acceptance của task; chạy, phải ĐỎ vì đúng lý do.
 L5 CÀI ĐẶT: viết code tối thiểu để xanh, theo kiến trúc mục 3, 6.
 L6 KIỂM: chạy `pnpm verify`. Dán 20 dòng cuối kết quả vào STATE.md.
 L7 TỰ PHẢN BIỆN: chạy checklist mục 8; mỗi mục ghi ĐẠT/KHÔNG. KHÔNG → sửa → quay L6.
 L8 GIỚI HẠN: tối đa 5 vòng L5-L7 cho một task. Quá 5: đánh dấu BLOCKED, ghi nguyên nhân + log lỗi + thử nghiệm đã làm
    vào STATE.md, `git stash`/revert thay đổi dở dang, chuyển task kế tiếp không phụ thuộc.
 L9 CHỐT: commit `feat(<task-id>): <mô tả>`, chuyển task DONE trong TASKS.md, cập nhật STATE.md
    (task vừa xong, task kế tiếp, câu hỏi mở).
 L10 TIẾP: quay L1.
Kết milestone: chạy "Kiểm toán milestone" (mục 9), thêm task bổ sung nếu phát hiện thiếu sót,
 chạy `pnpm test:e2e`, ghi báo cáo vào STATE.md, rồi DỪNG chờ người duyệt.

Hành vi cấm trong vòng lặp:
 - Xóa/skip/làm yếu test (.skip, .only, nới assertion) để pass.
 - Bỏ qua lỗi typecheck bằng any/ts-ignore/eslint-disable.
 - Khai báo DONE khi chưa chạy `pnpm verify` ở lượt này.
 - Sửa file ngoài phạm vi task mà không ghi lý do vào DECISIONS.md.
 - Đoán API/thuật toán khi spec đã có; spec và code mâu thuẫn → theo spec, ghi DECISIONS.md.
 - Viết lại toàn bộ file đang chạy tốt chỉ vì "đẹp hơn".

## 8. CHECKLIST TỰ PHẢN BIỆN (L7)
Nghiệp vụ:
 [ ] Mọi thao tác ghi nằm trong 1 transaction; ledger + chứng từ cùng commit.
 [ ] Có kiểm tra docstatus và quyền ở SERVER cho mọi action (không dựa UI).
 [ ] Không dùng float/number cho tiền & số lượng; làm tròn đúng chỗ, đúng ROUND_HALF_UP.
 [ ] Invariant của module có property test (ΣDr=ΣCr, tồn không âm, Σlịch=cost-salvage...).
 [ ] Hủy = bút toán đảo; không UPDATE/DELETE ledger.
 [ ] Cô lập tenant: có test truy cập chéo tenant bị chặn (RLS).
 [ ] Có test đồng thời cho đoạn tranh chấp (naming, stock post).
 [ ] Lỗi trả đúng mã trong envelope, thông báo tiếng Việt, có `fields` khi do validate.
Giao diện:
 [ ] Chỉ dùng packages/ui (shadcn); 0 input/button/table thô; 0 CSS file mới; 0 mock.
 [ ] Đủ 4 trạng thái loading/error/empty/data.
 [ ] Action bar/nút ẩn-hiện theo `permissions` + docstatus từ API, không theo tên role.
 [ ] Form khóa read-only khi docstatus≠0 (trừ allowOnSubmit).
 [ ] Có phím tắt/command palette đúng mục 5; focus ring rõ; điều hướng bằng Tab hợp lý.
 [ ] Nhìn như Linear: mật độ cao, không viền thừa, không bóng nặng, motion ≤220ms.
Kỹ thuật:
 [ ] Không any/ts-ignore; không file > 300 dòng; không import vòng; core không import db/react.
 [ ] Truy vấn list có index và phân trang keyset hoặc offset có giới hạn; không N+1.
 [ ] Không log dữ liệu nhạy cảm; không secret trong repo.

## 9. KIỂM TOÁN MILESTONE (ép tự cải thiện)
Sau khi xong mọi task của milestone, agent đóng vai reviewer độc lập và làm:
 K1. Liệt kê tính năng ERPNext "cùng khu vực" mà người dùng doanh nghiệp mong đợi (dựa kiến thức của bạn +
     checklist parity trong TASKS.md của milestone). Đánh dấu CÓ / THIẾU.
 K2. Mở 3 màn hình quan trọng nhất, soi từng điểm mục 5 và mục 8-Giao diện. Liệt kê điểm "sơ sài".
 K3. Duyệt lại thuật toán: chạy thêm property-based test với 1000 mẫu ngẫu nhiên cho invariant của module.
 K4. Với mỗi THIẾU/sơ sài: tạo task mới trong TASKS.md (ID `<milestone>-X<n>`), ưu tiên P0/P1/P2.
 K5. Làm hết task P0 phát sinh; P1/P2 để người quyết định.
 K6. Báo cáo ≤60 dòng: đã làm, chưa làm, rủi ro, quyết định cần người.

## 10. ĐỊNH NGHĨA "XONG"
Task: acceptance của task đạt + `pnpm verify` xanh + checklist mục 8 đạt + commit.
Milestone: mọi task DONE + `pnpm test:e2e` xanh + kiểm toán mục 9 xong + người duyệt.
Dự án MVP: M0-M8 DONE, demo kịch bản đầu-cuối (mục 11 TASKS.md) chạy bằng E2E.
