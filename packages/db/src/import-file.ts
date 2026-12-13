import { inflateRawSync } from "node:zlib";

/** Parser file import M9-T04: CSV đầy đủ quote/CRLF; XLSX tối thiểu
 * (zip central directory + sharedStrings + sheet đầu) không thư viện nặng. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = []; let cell = ""; let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i] as string;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((c) => c !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c !== "")) rows.push(row);
  const [header, ...body] = rows;
  if (!header) return [];
  return body.map((cells) => {
    const out: Record<string, string> = {};
    header.forEach((h, i) => { out[h.trim()] = cells[i] ?? ""; });
    return out;
  });
}

function unzip(buffer: Buffer): Map<string, Buffer> {
  // Tìm End of Central Directory từ cuối file.
  let eocd = -1;
  for (let i = buffer.length - 22; i >= 0; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("File XLSX không hợp lệ (không phải zip)");
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const files = new Map<string, Buffer>();
  for (let n = 0; n < count; n++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    files.set(name, method === 8 ? inflateRawSync(compressed) : Buffer.from(compressed));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

const xmlUnescape = (s: string) => s
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const columnIndex = (ref: string): number => {
  let index = 0;
  for (const ch of ref) {
    if (ch < "A" || ch > "Z") break;
    index = index * 26 + (ch.charCodeAt(0) - 64);
  }
  return index - 1;
};

export function parseXlsx(buffer: Buffer): Record<string, string>[] {
  const files = unzip(buffer);
  const shared: string[] = [];
  const sharedXml = files.get("xl/sharedStrings.xml")?.toString("utf8") ?? "";
  for (const si of sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    const parts = [...(si[1] as string).matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)]
      .map((m) => xmlUnescape(m[1] as string));
    shared.push(parts.join(""));
  }
  const sheetName = [...files.keys()].find((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k));
  if (!sheetName) throw new Error("File XLSX không có sheet dữ liệu");
  const sheetXml = (files.get(sheetName) as Buffer).toString("utf8");
  const grid: string[][] = [];
  for (const rowMatch of sheetXml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: string[] = [];
    for (const cellMatch of (rowMatch[1] as string).matchAll(/<c\s+([^>]*)>([\s\S]*?)<\/c>/g)) {
      const attrs = cellMatch[1] as string; const inner = cellMatch[2] as string;
      const ref = /r="([A-Z]+\d+)"/.exec(attrs)?.[1] ?? "";
      const type = /t="([^"]+)"/.exec(attrs)?.[1] ?? "n";
      const raw = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1]
        ?? /<t[^>]*>([\s\S]*?)<\/t>/.exec(inner)?.[1] ?? "";
      const value = type === "s" ? (shared[Number(raw)] ?? "") : xmlUnescape(raw);
      cells[columnIndex(ref)] = value;
    }
    if (cells.some((c) => c)) grid.push(cells);
  }
  const [header, ...body] = grid;
  if (!header) return [];
  return body.map((cells) => {
    const out: Record<string, string> = {};
    header.forEach((h, i) => { if (h) out[h.trim()] = cells[i] ?? ""; });
    return out;
  });
}
