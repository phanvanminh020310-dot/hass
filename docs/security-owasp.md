# Checklist bảo mật OWASP — Hass ERP (M10-T08)

Đối chiếu OWASP Top 10 với hiện trạng code. "ĐẠT" = có cơ chế + test;
"GIỚI HẠN" = đã biết, cần quyết định/vận hành bổ sung trước production.

| Hạng mục | Hiện trạng | Bằng chứng |
|---|---|---|
| A01 Broken Access Control | ĐẠT: RLS force mọi bảng tenant + policy, quyền DocType/ifOwner/User Permission ở server, search/AI lọc quyền trong SQL | `rls-audit.test.ts` liệt kê bảng thiếu RLS = rỗng; test T03/T04 không lộ bản ghi |
| A02 Cryptographic Failures | ĐẠT một phần: mật khẩu scrypt, token/API key/webhook secret chỉ lưu hash, JWT HS256, TOTP RFC6238. GIỚI HẠN: TLS do reverse proxy đảm nhiệm; JWT secret phải đủ dài và xoay định kỳ | core/auth, M10-T01 |
| A03 Injection | ĐẠT: truy vấn tham số hóa, field list qua whitelist regex, fuzz SQLi không phá bảng | `security.test.ts` fuzz |
| A04 Insecure Design | ĐẠT một phần: envelope lỗi thống nhất, rate limit login/API, idempotency, optimistic lock. GIỚI HẠN: rate limiter bộ nhớ tiến trình (nhiều instance cần kho chung) | M10-T01/T05 |
| A05 Security Misconfiguration | ĐẠT: headers nosniff/frame DENY/CSP default-src 'none'/referrer no-referrer, CORS allowlist (mặc định localhost, `CORS_ORIGINS` khi vận hành), không x-powered-by, lỗi 500 không lộ stack | `security.test.ts` headers+fuzz |
| A06 Vulnerable Components | GIỚI HẠN: chưa có quét CVE tự động trong CI; cần `pnpm audit`/Dependabot ở repo vận hành | — |
| A07 Auth Failures | ĐẠT: 2FA, refresh rotation + reuse revoke family, reset 1 lần/1h, audit đăng nhập, khóa theo rate limit. GIỚI HẠN: chưa khóa tài khoản theo ngưỡng riêng, email không tồn tại không ghi audit (không có tenant) | M10-T01/T05 |
| A08 Data Integrity | ĐẠT: ledger append-only + trigger, audit append-only, webhook HMAC, outbox cùng transaction | §4.5/§4.11, M10-T01 |
| A09 Logging/Monitoring | ĐẠT một phần: audit_log, metrics/tracing OTLP tắt mặc định, health sâu. GIỚI HẠN: chưa cảnh báo tự động/log tập trung | M10-T05 |
| A10 SSRF | ĐẠT một phần: webhook chặn localhost/IP nội bộ/metadata/credentials/non-http ở tạo + gửi. GIỚI HẠN: chưa resolve DNS (DNS rebinding), vận hành nên egress allowlist; `WEBHOOK_ALLOW_PRIVATE=1` chỉ dev | `security.test.ts` SSRF |

## Khác
- API key scope read/write/admin kiểm ở server; key read không ghi được (test).
- Upload đính kèm: allowlist loại, giới hạn kích thước, download attachment+nosniff, chéo tenant chặn (M10-X4).
- Body giới hạn 16MB; JSON hỏng/oversize trả envelope VALIDATION 400/413.
- Secret không commit: `.env` trong .gitignore, `.env.example` chỉ mẫu.
- Trước production cần: TLS + HSTS ở proxy, xoay JWT_SECRET, quét CVE, backup mã hóa + diễn tập restore, egress policy cho webhook/email, rate limit dùng kho chung khi chạy nhiều instance.
