import { scryptSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  RateLimiter, generateApiKey, hashPassword, hashToken, signWebhook,
  totpCode, verifyPassword, verifyTotp, verifyWebhook,
} from "./auth.js";

describe("M10-T01 auth core", () => {
  it("scrypt hash/verify, tương thích hash seed cũ salt:hash", () => {
    const stored = hashPassword("mat-khau-dung");
    expect(stored.startsWith("scrypt$")).toBe(true);
    expect(verifyPassword("mat-khau-dung", stored)).toBe(true);
    expect(verifyPassword("sai", stored)).toBe(false);
    expect(verifyPassword("x", "khong-phai-hash")).toBe(false);
    const legacy = `abc123:${scryptSync("hass-dev", "abc123", 64).toString("hex")}`;
    expect(verifyPassword("hass-dev", legacy)).toBe(true);
    expect(verifyPassword("sai", legacy)).toBe(false);
  });

  it("TOTP khớp test vector RFC 6238 (SHA1, 8 số)", () => {
    // Secret ASCII "12345678901234567890" mã hóa base32.
    const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    expect(totpCode(secret, 59_000, 8)).toBe("94287082");
    expect(totpCode(secret, 1_111_111_109_000, 8)).toBe("07081804");
    expect(totpCode(secret, 1_111_111_111_000, 8)).toBe("14050471");
    expect(totpCode(secret, 1_234_567_890_000, 8)).toBe("89005924");
    expect(totpCode(secret, 2_000_000_000_000, 8)).toBe("69279037");
    expect(verifyTotp(secret, "94287082", 59_000, 8)).toBe(true);
    expect(verifyTotp(secret, "00000000", 59_000, 8)).toBe(false);
    // Lệch một bước 30s vẫn chấp nhận (đồng hồ client lệch).
    expect(verifyTotp(secret, totpCode(secret, 89_000), 59_000)).toBe(true);
  });

  it("webhook HMAC ký và verify, sửa payload bị phát hiện", () => {
    const sig = signWebhook("whsec_test", '{"event":"invoice.submitted"}');
    expect(sig.startsWith("sha256=")).toBe(true);
    expect(verifyWebhook("whsec_test", '{"event":"invoice.submitted"}', sig)).toBe(true);
    expect(verifyWebhook("whsec_test", '{"event":"invoice.cancelled"}', sig)).toBe(false);
    expect(verifyWebhook("secret-khac", '{"event":"invoice.submitted"}', sig)).toBe(false);
  });

  it("API key có prefix tra cứu, hash token ổn định", () => {
    const key = generateApiKey();
    expect(key.plaintext.startsWith("hass_")).toBe(true);
    expect(key.prefix.length).toBeGreaterThanOrEqual(8);
    expect(hashToken(key.plaintext)).toBe(hashToken(key.plaintext));
    expect(hashToken(key.plaintext)).not.toContain(key.plaintext);
  });

  it("RateLimiter chặn sau giới hạn và mở lại sau cửa sổ", () => {
    const limiter = new RateLimiter(3, 60_000);
    expect(limiter.check("ip:1.2.3.4", 0).allowed).toBe(true);
    expect(limiter.check("ip:1.2.3.4", 1_000).allowed).toBe(true);
    expect(limiter.check("ip:1.2.3.4", 2_000).allowed).toBe(true);
    const blocked = limiter.check("ip:1.2.3.4", 3_000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterMs).toBeGreaterThan(0);
    expect(limiter.check("ip:5.6.7.8", 3_000).allowed).toBe(true);
    expect(limiter.check("ip:1.2.3.4", 61_000).allowed).toBe(true);
  });
});
