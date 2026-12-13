/**
 * AI Copilot chỉ đọc/soạn (M10-T04): parser quy tắc deterministic tiếng Việt,
 * không gọi LLM ngoài, không bịa — phần không hiểu được nói rõ.
 * Hàm thuần, không mutation, không import DB/HTTP.
 */
export interface NaturalFilter {
  field: string;
  op: "eq" | "gt" | "gte" | "lt" | "lte" | "contains";
  value: string;
}

export interface ParsedQuery {
  doctype: string | null;
  doctypeLabel: string | null;
  filters: NaturalFilter[];
  explanation: string;
  understood: string[];
  suggestions: string[];
}

const DOCTYPE_KEYWORDS: [string, string, string][] = [
  // [từ khóa không dấu, DocType, nhãn]
  ["hoa don ban", "Sales Invoice", "Hóa đơn bán"],
  ["hoa don mua", "Purchase Invoice", "Hóa đơn mua"],
  ["don ban hang", "Sales Order", "Đơn bán hàng"],
  ["don ban", "Sales Order", "Đơn bán hàng"],
  ["don mua hang", "Purchase Order", "Đơn mua hàng"],
  ["don mua", "Purchase Order", "Đơn mua hàng"],
  ["bao gia ban", "Quotation", "Báo giá bán"],
  ["bao gia", "Quotation", "Báo giá bán"],
  ["phieu thu", "Payment Entry", "Phiếu thu/chi"],
  ["phieu chi", "Payment Entry", "Phiếu thu/chi"],
  ["phieu kho", "Stock Entry", "Phiếu kho"],
  ["phieu nhap", "Purchase Receipt", "Phiếu nhập mua"],
  ["phieu xuat giao", "Delivery Note", "Phiếu xuất giao"],
  ["cong viec", "Task", "Công việc"],
  ["tai san", "Asset", "Tài sản"],
  ["khach tiem nang", "Lead", "Khách tiềm năng"],
  ["co hoi", "Opportunity", "Cơ hội bán hàng"],
  ["but toan", "Journal Entry", "Bút toán"],
  ["yeu cau thanh toan", "Payment Request", "Yêu cầu thanh toán"],
];

const SUGGESTIONS = [
  "hóa đơn bán chưa thanh toán tháng này",
  "công việc quá hạn ưu tiên cao",
  "đơn bán của khách Công ty ABC trên 10 triệu",
  "phiếu kho nháp tuần này",
];

/** Bỏ dấu tiếng Việt giữ nguyên độ dài chuỗi (ký tự dựng sẵn → 1 ký tự). */
export function unaccentPreserveLength(text: string): string {
  const map: Record<string, string> = {
    à: "a", á: "a", ả: "a", ã: "a", ạ: "a", ă: "a", ằ: "a", ắ: "a", ẳ: "a", ẵ: "a", ặ: "a",
    â: "a", ầ: "a", ấ: "a", ẩ: "a", ẫ: "a", ậ: "a", đ: "d",
    è: "e", é: "e", ẻ: "e", ẽ: "e", ẹ: "e", ê: "e", ề: "e", ế: "e", ể: "e", ễ: "e", ệ: "e",
    ì: "i", í: "i", ỉ: "i", ĩ: "i", ị: "i",
    ò: "o", ó: "o", ỏ: "o", õ: "o", ọ: "o", ô: "o", ồ: "o", ố: "o", ổ: "o", ỗ: "o", ộ: "o",
    ơ: "o", ờ: "o", ớ: "o", ở: "o", ỡ: "o", ợ: "o",
    ù: "u", ú: "u", ủ: "u", ũ: "u", ụ: "u", ư: "u", ừ: "u", ứ: "u", ử: "u", ữ: "u", ự: "u",
    ỳ: "y", ý: "y", ỷ: "y", ỹ: "y", ỵ: "y",
  };
  return [...text].map((ch) => {
    const lower = ch.toLowerCase();
    const mapped = map[lower];
    if (!mapped) return lower;
    return ch === lower ? mapped : mapped.toUpperCase();
  }).join("");
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function dateRange(
  normalized: string, today: string,
): { from: string; toExclusive: string; label: string } | null {
  const base = new Date(`${today}T00:00:00Z`);
  const y = base.getUTCFullYear();
  const m = base.getUTCMonth();
  if (normalized.includes("thang nay")) {
    return { from: isoDate(new Date(Date.UTC(y, m, 1))),
      toExclusive: isoDate(new Date(Date.UTC(y, m + 1, 1))), label: "tháng này" };
  }
  if (normalized.includes("thang truoc")) {
    return { from: isoDate(new Date(Date.UTC(y, m - 1, 1))),
      toExclusive: isoDate(new Date(Date.UTC(y, m, 1))), label: "tháng trước" };
  }
  if (normalized.includes("tuan nay")) {
    const dow = (base.getUTCDay() + 6) % 7; // thứ Hai = 0
    const monday = new Date(base.getTime() - dow * 86_400_000);
    return { from: isoDate(monday),
      toExclusive: isoDate(new Date(monday.getTime() + 7 * 86_400_000)), label: "tuần này" };
  }
  if (normalized.includes("hom nay")) {
    return { from: today,
      toExclusive: isoDate(new Date(base.getTime() + 86_400_000)), label: "hôm nay" };
  }
  if (normalized.includes("nam nay")) {
    return { from: `${y}-01-01`, toExclusive: `${y + 1}-01-01`, label: "năm nay" };
  }
  return null;
}

const AMOUNT_RE = /(tren|lon hon|tu|duoi|nho hon|toi da)\s+([\d.,]+)\s*(ty|trieu|nghin|ngan|k)?/;

function parseAmount(normalized: string): { op: "gt" | "lt"; value: string } | null {
  const match = AMOUNT_RE.exec(normalized);
  if (!match) return null;
  const [, direction, rawNumber, unit] = match;
  if (!direction || !rawNumber) return null;
  const multiplier = unit === "ty" ? 1_000_000_000
    : unit === "trieu" ? 1_000_000
    : unit ? 1_000 : 1;
  // "1,5" = 1.5; "10.000.000" = 10000000 (chấm ngăn nghìn khi không có đơn vị).
  const numeric = unit
    ? Number(rawNumber.replace(/\./g, "").replace(",", "."))
    : Number(rawNumber.replace(/[.,]/g, ""));
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  const value = Math.round(numeric * multiplier);
  const op = ["tren", "lon hon", "tu"].includes(direction) ? "gt" : "lt";
  return { op, value: String(value) };
}

export function parseNaturalFilter(text: string, today: string): ParsedQuery {
  const normalized = unaccentPreserveLength(text.trim());
  const filters: NaturalFilter[] = [];
  const understood: string[] = [];

  const found = DOCTYPE_KEYWORDS.find(([keyword]) => normalized.includes(keyword));
  const doctype = found?.[1] ?? null;
  const doctypeLabel = found?.[2] ?? null;
  if (doctypeLabel) understood.push(doctypeLabel);

  if (!doctype) {
    return {
      doctype: null, doctypeLabel: null, filters: [],
      explanation: "Tôi chưa hiểu câu hỏi này nên không đoán kết quả. "
        + "Hãy nêu loại chứng từ (hóa đơn bán, công việc, đơn bán…) kèm điều kiện.",
      understood, suggestions: SUGGESTIONS,
    };
  }

  const dateField = doctype === "Task" ? "due_date" : "posting_date";
  if (normalized.includes("chua thanh toan")) {
    filters.push({ field: "outstanding_amount", op: "gt", value: "0" });
    understood.push("chưa thanh toán (còn nợ > 0)");
  } else if (normalized.includes("da thanh toan")) {
    filters.push({ field: "outstanding_amount", op: "eq", value: "0" });
    understood.push("đã thanh toán hết");
  }
  if (normalized.includes("qua han")) {
    filters.push({ field: doctype === "Task" ? "due_date" : "due_date", op: "lt", value: today });
    understood.push(`quá hạn (hạn < ${today})`);
  }
  if (/\bnhap\b/.test(normalized)) {
    filters.push({ field: "docstatus", op: "eq", value: "0" });
    understood.push("trạng thái Nháp");
  } else if (normalized.includes("da ghi so")) {
    filters.push({ field: "docstatus", op: "eq", value: "1" });
    understood.push("trạng thái Đã ghi sổ");
  } else if (normalized.includes("da huy")) {
    filters.push({ field: "docstatus", op: "eq", value: "2" });
    understood.push("trạng thái Đã hủy");
  }
  for (const [keyword, value] of [["uu tien cao", "Cao"],
    ["uu tien trung binh", "Trung bình"], ["uu tien thap", "Thấp"]] as const) {
    if (normalized.includes(keyword)) {
      filters.push({ field: "priority", op: "eq", value });
      understood.push(`ưu tiên ${value}`);
    }
  }
  if (normalized.includes("hoan thanh")) {
    filters.push({ field: "status", op: "eq", value: "Hoàn thành" });
    understood.push("trạng thái Hoàn thành");
  } else if (normalized.includes("dang lam")) {
    filters.push({ field: "status", op: "eq", value: "Đang làm" });
    understood.push("trạng thái Đang làm");
  }

  const range = dateRange(normalized, today);
  if (range) {
    filters.push({ field: dateField, op: "gte", value: range.from });
    filters.push({ field: dateField, op: "lt", value: range.toExclusive });
    understood.push(`${range.label} (${range.from} → ${range.toExclusive})`);
  }

  const amount = parseAmount(normalized);
  if (amount) {
    filters.push({ field: "grand_total", op: amount.op, value: amount.value });
    understood.push(`tổng tiền ${amount.op === "gt" ? ">" : "<"} ${amount.value}`);
  }

  // Đối tác: "của khách X" / "khách hàng X" / "nhà cung cấp X" (lấy tên gốc có dấu).
  const partyMatch = /(?:cua khach|khach hang|nha cung cap|cua ncc)\s+(.+?)(?=\s+(?:tren|duoi|thang|tuan|nam|hom|chua|da|qua)\b|$)/.exec(normalized);
  if (partyMatch?.[1]) {
    const start = normalized.indexOf(partyMatch[1]);
    const originalName = text.trim().slice(start, start + partyMatch[1].length).trim();
    const isSupplier = normalized.includes("nha cung cap") || normalized.includes("cua ncc");
    if (originalName) {
      filters.push({
        field: isSupplier ? "supplier" : "customer",
        op: "contains", value: originalName,
      });
      understood.push(`${isSupplier ? "nhà cung cấp" : "khách hàng"} chứa "${originalName}"`);
    }
  }

  return {
    doctype, doctypeLabel, filters, understood,
    explanation: `Tìm ${doctypeLabel}` + (understood.length > 1
      ? ` với điều kiện: ${understood.slice(1).join("; ")}.`
      : " (chưa có điều kiện lọc nào được nhận diện)."),
    suggestions: SUGGESTIONS,
  };
}

// --- Giải thích lỗi API (§3-A10), không bịa mã lạ ---
const ERROR_EXPLANATIONS: Record<string, { title: string; explanation: string; suggestion: string }> = {
  VALIDATION: { title: "Dữ liệu chưa hợp lệ",
    explanation: "Một hoặc nhiều trường không đạt quy tắc kiểm tra ở máy chủ.",
    suggestion: "Xem thông báo dưới từng trường, sửa rồi thử lại." },
  FORBIDDEN: { title: "Không có quyền",
    explanation: "Vai trò của bạn không được cấp quyền cho thao tác hoặc bản ghi này.",
    suggestion: "Liên hệ System Manager để được cấp quyền hoặc giao việc." },
  UNAUTHORIZED: { title: "Chưa đăng nhập hoặc phiên hết hạn",
    explanation: "Token xác thực thiếu, sai hoặc đã hết hạn.",
    suggestion: "Đăng nhập lại; nếu bật 2FA hãy nhập mã 6 số." },
  NOT_FOUND: { title: "Không tìm thấy bản ghi",
    explanation: "Bản ghi không tồn tại hoặc thuộc doanh nghiệp khác.",
    suggestion: "Kiểm tra lại mã chứng từ và doanh nghiệp đang chọn." },
  CONFLICT: { title: "Xung đột phiên bản",
    explanation: "Bản ghi đã bị người khác sửa trong lúc bạn đang mở (khóa lạc quan).",
    suggestion: "Tải lại trang để lấy bản mới nhất rồi sửa tiếp." },
  DOCSTATUS_INVALID: { title: "Trạng thái chứng từ không cho phép",
    explanation: "Chứng từ đã ghi sổ/hủy nên không sửa hoặc chuyển trạng thái như vậy được.",
    suggestion: "Dùng Sửa đổi (Amend) từ bản đã hủy, hoặc hủy chứng từ trước." },
  PERIOD_CLOSED: { title: "Kỳ kế toán đã khóa",
    explanation: "Ngày ghi sổ nằm trong kỳ đã khóa nên không ghi thêm bút toán được.",
    suggestion: "Đổi ngày ghi sổ sang kỳ đang mở hoặc nhờ kế toán trưởng mở khóa kỳ." },
  INSUFFICIENT_STOCK: { title: "Tồn kho không đủ",
    explanation: "Số lượng xuất vượt tồn hiện có tại kho (hoặc lô/serial đã hết).",
    suggestion: "Kiểm tra tồn theo kho, nhập thêm hoặc giảm số lượng xuất." },
  UNBALANCED: { title: "Bút toán chưa cân Nợ/Có",
    explanation: "Tổng Nợ và tổng Có chênh nhau quá mức làm tròn cho phép.",
    suggestion: "Rà soát từng dòng tài khoản để tổng Nợ bằng tổng Có." },
  LINKED_DOCUMENTS: { title: "Còn chứng từ liên kết",
    explanation: "Chứng từ khác đang tham chiếu nên chưa hủy/xóa được.",
    suggestion: "Hủy các chứng từ liên kết được liệt kê trước." },
  RATE_LIMITED: { title: "Quá nhiều yêu cầu",
    explanation: "Bạn thao tác quá nhanh nên hệ thống tạm giới hạn tần suất.",
    suggestion: "Chờ ít phút rồi thử lại." },
  INTERNAL: { title: "Lỗi hệ thống",
    explanation: "Máy chủ gặp lỗi ngoài dự kiến khi xử lý yêu cầu.",
    suggestion: "Thử lại sau; nếu lặp lại hãy báo quản trị kèm thời điểm lỗi." },
};

export function explainApiError(
  code: string, message: string,
): { code: string; title: string; explanation: string; suggestion: string } {
  const known = ERROR_EXPLANATIONS[code];
  if (known) return { code, ...known, explanation: `${known.explanation} Máy chủ báo: ${message}` };
  return {
    code, title: "Lỗi chưa có giải thích sẵn",
    explanation: `Mã lỗi ${code} chưa có giải thích trong hệ thống. Thông điệp gốc từ server: ${message}`,
    suggestion: "Giữ nguyên thông điệp này khi báo quản trị, đừng tự suy diễn nguyên nhân.",
  };
}
