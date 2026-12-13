import {
  createHash, createHmac, randomBytes, scryptSync, timingSafeEqual,
} from "node:crypto";

/**
 * Auth thuần (M10-T01): scrypt mật khẩu, TOTP RFC 6238, token/API key,
 * webhook HMAC, rate limiter. Chỉ node:crypto, không thư viện ngoài.
 * Core không import DB/HTTP/React (§6).
 */

// --- Mật khẩu: scrypt, định dạng scrypt$N$r$p$saltHex$hashHex ---
const SCRYPT = { N: 16384, r: 8, p: 1, keyLen: 64 } as const;

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, SCRYPT.keyLen, SCRYPT).toString("hex");
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt}$${hash}`;
}

function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  return ba.length === bb.length && ba.length > 0 && timingSafeEqual(ba, bb);
}

export function verifyPassword(password: string, stored: string | null): boolean {
  if (!stored) return false;
  try {
    if (stored.startsWith("scrypt$")) {
      const [, n, r, p, salt, hash] = stored.split("$");
      if (!n || !r || !p || !salt || !hash) return false;
      const derived = scryptSync(password, salt, hash.length / 2, {
        N: Number(n), r: Number(r), p: Number(p),
      }).toString("hex");
      return safeEqualHex(derived, hash);
    }
    // Định dạng seed cũ "salt:hash" (scrypt mặc định, 64 byte).
    const [salt, hash] = stored.split(":");
    if (!salt || !hash) return false;
    return safeEqualHex(scryptSync(password, salt, 64).toString("hex"), hash);
  } catch {
    return false;
  }
}

// --- Token ngẫu nhiên (refresh/reset/API key): chỉ lưu hash SHA-256 ---
export function generateToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function generateApiKey(): { plaintext: string; prefix: string } {
  const prefix = randomBytes(6).toString("hex");
  return { plaintext: `hass_${prefix}_${generateToken(24)}`, prefix };
}

// --- TOTP RFC 6238 (HOTP RFC 4226 + bước thời gian 30s, HMAC-SHA1) ---
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of clean) {
    const idx = BASE32.indexOf(ch);
    if (idx < 0) throw new Error("Secret TOTP không phải base32 hợp lệ");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function totpCode(secretBase32: string, timeMs: number, digits = 6): string {
  const counter = Math.floor(timeMs / 30_000);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", base32Decode(secretBase32)).update(msg).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  const binary =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    (((digest[offset + 1] ?? 0) & 0xff) << 16) |
    (((digest[offset + 2] ?? 0) & 0xff) << 8) |
    ((digest[offset + 3] ?? 0) & 0xff);
  return String(binary % 10 ** digits).padStart(digits, "0");
}

export function verifyTotp(
  secretBase32: string, code: string, timeMs: number, digits = 6,
): boolean {
  const clean = code.replace(/\s/g, "");
  if (!new RegExp(`^\\d{${digits}}$`).test(clean)) return false;
  // Chấp nhận lệch ±1 bước (30s) cho đồng hồ client.
  return [-30_000, 0, 30_000].some((delta) => {
    const expected = totpCode(secretBase32, timeMs + delta, digits);
    return timingSafeEqual(Buffer.from(expected), Buffer.from(clean));
  });
}

export function totpOtpauthUrl(secret: string, account: string, issuer = "Hass ERP"): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&digits=6&period=30`;
}

// --- Webhook HMAC ---
/**
 * Khóa ký = SHA-256(secret) dạng hex: DB chỉ lưu hash này, không lưu secret
 * gốc; bên nhận tự tính SHA-256(secret) rồi HMAC-SHA256 trên payload thô.
 * Header: X-Hass-Signature: sha256=<hex>.
 */
export function webhookSigningKey(secret: string): string {
  return hashToken(secret);
}

export function signWebhookWithKey(signingKeyHex: string, payload: string): string {
  return `sha256=${createHmac("sha256", signingKeyHex).update(payload).digest("hex")}`;
}

export function signWebhook(secret: string, payload: string): string {
  return signWebhookWithKey(webhookSigningKey(secret), payload);
}

export function verifyWebhook(secret: string, payload: string, signature: string): boolean {
  const expected = signWebhook(secret, payload);
  const a = Buffer.from(expected);
  const b = Buffer.from(signature.trim());
  return a.length === b.length && timingSafeEqual(a, b);
}

// --- Rate limiter cửa sổ cố định (bộ nhớ tiến trình) ---
export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
}

/**
 * Giới hạn theo khóa (IP/email/user). Lưu trong bộ nhớ: đủ cho một tiến
 * trình API; nhiều instance cần kho dùng chung (ghi giới hạn ở STATE.md).
 */
export class RateLimiter {
  private readonly buckets = new Map<string, { windowStart: number; count: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  check(key: string, nowMs: number = Date.now()): RateLimitResult {
    const bucket = this.buckets.get(key);
    if (!bucket || nowMs - bucket.windowStart >= this.windowMs) {
      this.buckets.set(key, { windowStart: nowMs, count: 1 });
      if (this.buckets.size > 10_000) this.prune(nowMs);
      return { allowed: true, remaining: this.limit - 1, retryAfterMs: 0 };
    }
    bucket.count += 1;
    if (bucket.count > this.limit) {
      return {
        allowed: false, remaining: 0,
        retryAfterMs: this.windowMs - (nowMs - bucket.windowStart),
      };
    }
    return { allowed: true, remaining: this.limit - bucket.count, retryAfterMs: 0 };
  }

  private prune(nowMs: number): void {
    for (const [key, bucket] of this.buckets) {
      if (nowMs - bucket.windowStart >= this.windowMs) this.buckets.delete(key);
    }
  }
}

/**
 * Chống SSRF cho webhook (M10-T08): chỉ http/https, không credentials trong
 * URL, chặn localhost/tên nội bộ và IP literal private/reserved/metadata.
 * Giới hạn: chưa resolve DNS nên DNS rebinding tới IP nội bộ chưa bị chặn ở
 * lớp này; vận hành thật nên egress proxy/allowlist. WEBHOOK_ALLOW_PRIVATE=1
 * chỉ cho dev nội bộ có chủ đích.
 */
export function validateWebhookUrl(raw: string, allowPrivate = false): string {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("URL webhook không hợp lệ"); }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("URL webhook chỉ nhận http/https");
  }
  if (url.username || url.password) {
    throw new Error("URL webhook không được chứa thông tin đăng nhập");
  }
  if (allowPrivate) return url.toString();
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost")
    || host.endsWith(".local") || host.endsWith(".internal")
    || host === "metadata.google.internal") {
    throw new Error("URL webhook trỏ tới địa chỉ nội bộ bị chặn (SSRF)");
  }
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a = 0, b = 0] = v4.slice(1).map(Number);
    const privateOrReserved =
      a === 0 || a === 10 || a === 127 || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127) || a >= 224;
    if (privateOrReserved) {
      throw new Error("URL webhook trỏ tới IP nội bộ/dành riêng bị chặn (SSRF)");
    }
  }
  if (host.includes(":") && (host === "::1" || host.startsWith("fe80:")
    || host.startsWith("fc") || host.startsWith("fd") || host === "::")) {
    throw new Error("URL webhook trỏ tới IPv6 nội bộ bị chặn (SSRF)");
  }
  return url.toString();
}
