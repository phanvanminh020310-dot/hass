import type { DocTypeDef } from "@hass/meta";
import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { importBatch } from "./import-batch.js";
import { parseCsv, parseXlsx } from "./import-file.js";
import { migrate } from "./migrate.js";
import { withTenant } from "./tenant.js";

const perm = {
  role: "System Manager", permlevel: 0, read: true, write: true, create: true,
  delete: true, submit: true, cancel: true, amend: true, report: true,
  export: true, print: true, share: true, ifOwner: false,
};
const def: DocTypeDef = {
  name: "Import Item", module: "Kernel", isSubmittable: false,
  namingRule: { kind: "series", pattern: "IMP-{YYYY}-{#####}" },
  titleField: "title", sortField: "modified", searchFields: ["title"],
  fields: [
    { fieldname: "title", label: "Tiêu đề", fieldtype: "Data", reqd: true },
    { fieldname: "note", label: "Ghi chú", fieldtype: "Data" },
  ],
  permissions: [perm], controller: "ImportItemController",
};

/** Dựng XLSX tối thiểu (zip store, không nén) để test parser thật. */
function buildXlsx(): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = (crcTable[(c ^ b) & 0xff] as number) ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const files: [string, string][] = [
    ["xl/sharedStrings.xml",
      `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="6" uniqueCount="6">` +
      ["title", "note", "Hàng một", "ghi chú, có phẩy", "Hàng hai", "thường"]
        .map((s) => `<si><t>${s}</t></si>`).join("") + "</sst>"],
    ["xl/worksheets/sheet1.xml",
      `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
      `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>` +
      `<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c></row>` +
      `<row r="3"><c r="A3" t="s"><v>4</v></c><c r="B3" t="s"><v>5</v></c></row>` +
      `</sheetData></worksheet>`],
  ];
  const chunks: Buffer[] = []; const central: Buffer[] = []; let offset = 0;
  for (const [name, content] of files) {
    const nameBuf = Buffer.from(name); const data = Buffer.from(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc32(data), 14); local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    chunks.push(local, nameBuf, data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6);
    cen.writeUInt32LE(crc32(data), 16); cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(data.length, 24); cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, end]);
}

describe("M9-T04 import CSV/XLSX dry-run + COPY batch", () => {
  let db: TestDatabase; let tenantId = "";
  beforeAll(async () => {
    db = await startTestDatabase(); await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>("INSERT INTO tenant (name) VALUES ('TI') RETURNING id");
    tenantId = t.rows[0]?.id ?? "";
  }, 180_000);
  afterAll(async () => { await db.stop(); });

  it("parseCsv xử lý quote, phẩy trong ô, CRLF", () => {
    const rows = parseCsv('title,note\r\n"Hàng, một","nói ""xin chào"""\r\nHàng hai,thường\r\n');
    expect(rows).toEqual([
      { title: "Hàng, một", note: 'nói "xin chào"' },
      { title: "Hàng hai", note: "thường" },
    ]);
  });

  it("parseXlsx đọc sharedStrings + sheet đầu", () => {
    expect(parseXlsx(buildXlsx())).toEqual([
      { title: "Hàng một", note: "ghi chú, có phẩy" },
      { title: "Hàng hai", note: "thường" },
    ]);
  });

  it("dry-run báo lỗi từng dòng không ghi; import thật dòng lỗi không hỏng dòng đúng", async () => {
    const rows = [
      { title: "Đúng 1", note: "a" },
      { note: "thiếu title" },
      { title: "Đúng 2", note: "b" },
    ];
    const dry = await withTenant(db.pool, tenantId, (c) =>
      importBatch(c, tenantId, def, rows, "user-1", { dryRun: true }));
    expect(dry).toMatchObject({ total: 3, valid: 2, created: 0 });
    expect(dry.errors).toHaveLength(1);
    expect(dry.errors[0]?.row).toBe(2);

    const real = await withTenant(db.pool, tenantId, (c) =>
      importBatch(c, tenantId, def, rows, "user-1", { dryRun: false }));
    expect(real.created).toBe(2);
    expect(real.names).toHaveLength(2);
    const count = await withTenant(db.pool, tenantId, async (c) => {
      const r = await c.query<{ n: string }>(
        "SELECT COUNT(*)::text AS n FROM document WHERE tenant_id=$1 AND doctype='Import Item'", [tenantId]);
      return r.rows[0]?.n;
    });
    expect(count).toBe("2");
  });

  it("50k dòng COPY batch dưới 60 giây", async () => {
    const rows = Array.from({ length: 50_000 }, (_, i) => ({
      title: `Hàng ${i + 1}`, note: "bulk",
    }));
    const started = Date.now();
    const result = await withTenant(db.pool, tenantId, (c) =>
      importBatch(c, tenantId, def, rows, "user-1", { dryRun: false }));
    const elapsedMs = Date.now() - started;
    expect(result.created).toBe(50_000);
    expect(elapsedMs).toBeLessThan(60_000);
    console.info(`M9-T04 import 50k COPY: ${elapsedMs}ms`);
  }, 120_000);
});
