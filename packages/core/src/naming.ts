/** Naming series §4.3: token {YYYY} {YY} {MM} {#####} {COMPANY_ABBR}. */
export interface NamingContext {
  date: Date;
  companyAbbr?: string;
}

export interface ParsedPattern {
  /** Pattern đã thay token cố định, phần số thay bằng {#}: khóa đếm. */
  seriesKey: string;
  /** Độ rộng phần số (số dấu #). */
  width: number;
  /** Tiền tố đã thay token, đứng trước phần số. */
  prefix: string;
  suffix: string;
}

export function parseNamingPattern(pattern: string, ctx: NamingContext): ParsedPattern {
  const year = String(ctx.date.getUTCFullYear());
  const replaced = pattern
    .replaceAll("{YYYY}", year)
    .replaceAll("{YY}", year.slice(2))
    .replaceAll("{MM}", String(ctx.date.getUTCMonth() + 1).padStart(2, "0"))
    .replaceAll("{COMPANY_ABBR}", ctx.companyAbbr ?? "");
  const match = replaced.match(/\{(#+)\}/);
  if (!match || match.index === undefined) {
    throw new Error(`Pattern naming thiếu token số {#####}: ${pattern}`);
  }
  const width = match[1]?.length ?? 0;
  return {
    seriesKey: replaced.replace(/\{#+\}/, "{#}"),
    width,
    prefix: replaced.slice(0, match.index),
    suffix: replaced.slice(match.index + match[0].length),
  };
}

export function formatName(parsed: ParsedPattern, current: number): string {
  return `${parsed.prefix}${String(current).padStart(parsed.width, "0")}${parsed.suffix}`;
}
