import { createHash, createHmac } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";

/**
 * Object storage đính kèm M10-X4: đĩa local (mặc định, ngoài repo) hoặc
 * S3-compatible (SigV4 path-style, cấu hình env). Key luôn chứa tenant_id
 * ở đầu do caller tạo; storage chặn traversal ra ngoài gốc.
 */
export interface ObjectStorage {
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
}

function safeKey(key: string): string {
  if (!key || key.includes("..") || key.startsWith("/") || key.includes("\\")
    || key.includes("\0")) {
    throw new Error(`Storage key không hợp lệ: ${key}`);
  }
  return key;
}

export class LocalDiskStorage implements ObjectStorage {
  constructor(private root: string) {}
  private pathOf(key: string): string {
    const path = resolve(join(this.root, safeKey(key)));
    if (!path.startsWith(resolve(this.root) + sep)) {
      throw new Error(`Storage key thoát khỏi thư mục gốc: ${key}`);
    }
    return path;
  }
  async put(key: string, data: Buffer): Promise<void> {
    const path = this.pathOf(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
  }
  async get(key: string): Promise<Buffer | null> {
    try { return await readFile(this.pathOf(key)); }
    catch { return null; }
  }
  async delete(key: string): Promise<void> {
    await rm(this.pathOf(key), { force: true });
  }
}

export interface S3Config {
  endpoint: string; bucket: string;
  accessKey: string; secretKey: string; region: string;
}

/** S3-compatible tối thiểu: PUT/GET/DELETE ký SigV4, path-style. */
export class S3Storage implements ObjectStorage {
  constructor(private cfg: S3Config) {}

  private async request(method: string, key: string, body?: Buffer,
    contentType?: string): Promise<Response> {
    const url = new URL(`${this.cfg.endpoint.replace(/\/$/, "")}/${this.cfg.bucket}/${safeKey(key)}`);
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);
    const payloadHash = createHash("sha256").update(body ?? Buffer.alloc(0)).digest("hex");
    const headers: Record<string, string> = {
      host: url.host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate,
      ...(contentType ? { "content-type": contentType } : {}),
    };
    const signedHeaders = Object.keys(headers).sort().join(";");
    const canonicalHeaders = Object.keys(headers).sort()
      .map((h) => `${h}:${headers[h]}\n`).join("");
    const canonicalRequest = [method, url.pathname, "", canonicalHeaders,
      signedHeaders, payloadHash].join("\n");
    const scope = `${dateStamp}/${this.cfg.region}/s3/aws4_request`;
    const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope,
      createHash("sha256").update(canonicalRequest).digest("hex")].join("\n");
    const hmac = (key: Buffer | string, data: string) =>
      createHmac("sha256", key).update(data).digest();
    const signingKey = hmac(hmac(hmac(hmac(
      `AWS4${this.cfg.secretKey}`, dateStamp), this.cfg.region), "s3"), "aws4_request");
    const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");
    headers["authorization"] =
      `AWS4-HMAC-SHA256 Credential=${this.cfg.accessKey}/${scope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`;
    return fetch(url, { method, headers, ...(body ? { body } : {}) });
  }

  async put(key: string, data: Buffer, contentType: string): Promise<void> {
    const res = await this.request("PUT", key, data, contentType);
    if (!res.ok) throw new Error(`S3 PUT thất bại: HTTP ${res.status}`);
  }
  async get(key: string): Promise<Buffer | null> {
    const res = await this.request("GET", key);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`S3 GET thất bại: HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }
  async delete(key: string): Promise<void> {
    const res = await this.request("DELETE", key);
    if (!res.ok && res.status !== 404) {
      throw new Error(`S3 DELETE thất bại: HTTP ${res.status}`);
    }
  }
}

export function storageFromEnv(): ObjectStorage {
  if (process.env["STORAGE_DRIVER"] === "s3") {
    const endpoint = process.env["S3_ENDPOINT"];
    const bucket = process.env["S3_BUCKET"];
    const accessKey = process.env["S3_ACCESS_KEY"];
    const secretKey = process.env["S3_SECRET_KEY"];
    if (!endpoint || !bucket || !accessKey || !secretKey) {
      throw new Error("STORAGE_DRIVER=s3 cần S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY");
    }
    return new S3Storage({ endpoint, bucket, accessKey, secretKey,
      region: process.env["S3_REGION"] ?? "us-east-1" });
  }
  const dir = process.env["ATTACHMENT_STORAGE_DIR"]
    ?? join(process.env["XDG_DATA_HOME"] ?? join(homedir(), ".local", "share"),
      "hass-attachments");
  return new LocalDiskStorage(dir);
}
