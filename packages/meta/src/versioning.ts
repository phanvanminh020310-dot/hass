import { createHash } from "node:crypto";
import type { DocTypeDef } from "./types.js";

/** Versioning metadata: hash chuẩn hóa của DocTypeDef để phát hiện thay đổi. */
export function hashDocType(def: DocTypeDef): string {
  const canonical = JSON.stringify(def, Object.keys(def).sort());
  // JSON.stringify với replacer mảng chỉ lọc khóa cấp cao; chuẩn hóa sâu bằng đệ quy:
  const deep = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(deep);
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(value as Record<string, unknown>).sort()) {
        out[key] = deep((value as Record<string, unknown>)[key]);
      }
      return out;
    }
    return value;
  };
  void canonical;
  return createHash("sha256").update(JSON.stringify(deep(def))).digest("hex");
}

export interface MetadataVersion {
  doctype: string;
  hash: string;
  fieldCount: number;
}

export function metadataVersion(def: DocTypeDef): MetadataVersion {
  return { doctype: def.name, hash: hashDocType(def), fieldCount: def.fields.length };
}

export function metadataChanged(before: DocTypeDef, after: DocTypeDef): boolean {
  return hashDocType(before) !== hashDocType(after);
}
