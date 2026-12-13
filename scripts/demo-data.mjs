// Dữ liệu DEMO cho môi trường dev/demo — tạo QUA API THẬT (không ghi thẳng DB,
// không mock UI): mọi chứng từ đi qua đúng nghiệp vụ server (ghi sổ sinh GL/kho/
// công nợ như người dùng thật). Chạy sau khi đã seed dev và API đang chạy:
//
//   node scripts/demo-data.mjs
//   HASS_API_URL=http://127.0.0.1:4000 node scripts/demo-data.mjs
//
// Tài khoản mặc định admin@mau.local / hass-dev (seed dev, chỉ dùng dev/test);
// đổi bằng HASS_DEMO_EMAIL / HASS_DEMO_PASSWORD. Script tự dừng nếu đã có dữ
// liệu demo (hóa đơn có ghi chú "[demo]") để không nhân đôi khi chạy lại.
const API = (process.env.HASS_API_URL ?? "http://127.0.0.1:4100").replace(/\/$/, "");
const EMAIL = process.env.HASS_DEMO_EMAIL ?? "admin@mau.local";
const PASSWORD = process.env.HASS_DEMO_PASSWORD ?? "hass-dev";
const COMPANY = "Công ty Thương mại Mẫu";
const MARK = "[demo] Dữ liệu demo dev";

let token = "";
async function call(method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.ok === false) {
    throw new Error(
      `${method} ${path} -> HTTP ${res.status}: ${JSON.stringify(json).slice(0, 400)}`,
    );
  }
  return json.data;
}
const docPath = (doctype) => `/api/${encodeURIComponent(doctype)}`;

async function createDoc(doctype, data, children) {
  return call("POST", docPath(doctype), { data, ...(children ? { children } : {}) });
}
async function submitDoc(doctype, doc) {
  const submitted = await call("POST", `${docPath(doctype)}/${doc.id}/submit`, {});
  console.log(`  ghi sổ ${doctype} ${submitted.name}`);
  return submitted;
}
async function createAndSubmit(doctype, data, children) {
  return submitDoc(doctype, await createDoc(doctype, data, children));
}

async function main() {
  const health = await call("GET", "/health");
  console.log(`API ${API} health=${health.status} migration=${health.migrationVersion}`);
  const login = await call("POST", "/auth/login", { email: EMAIL, password: PASSWORD });
  token = login.token;
  console.log(`Đăng nhập ${EMAIL} OK`);

  const existing = await call("GET", `${docPath("Sales Invoice")}?limit=200`);
  if (existing.some((d) => String(d.data?.remarks ?? "").includes("[demo]"))) {
    console.log("Đã có dữ liệu demo (hóa đơn [demo]) — bỏ qua, không tạo trùng.");
    return;
  }

  // Khách hàng + mặt hàng demo.
  const customers = [
    {
      name: "Công ty TNHH Minh Phát (demo)",
      taxId: "0101234567",
      creditLimit: "300000000",
      defaultPriceList: "Giá bán lẻ",
    },
    {
      name: "Siêu thị An Bình (demo)",
      taxId: "0302345678",
      creditLimit: "200000000",
      defaultPriceList: "Giá bán lẻ",
    },
    {
      name: "Nhà phân phối Thịnh Vượng (demo)",
      taxId: "0313456789",
      creditLimit: "500000000",
      defaultPriceList: "Giá bán lẻ",
    },
  ];
  const knownCustomers = new Set((await call("GET", "/api/parties/customers")).map((c) => c.name));
  for (const c of customers) {
    if (!knownCustomers.has(c.name)) await call("POST", "/api/parties/customers", c);
    console.log(`Khách hàng: ${c.name}`);
  }
  const items = [
    { itemCode: "SP-003", name: "Cà phê hòa tan 3in1 hộp 20 gói", price: "65000" },
    { itemCode: "SP-004", name: "Bánh quy bơ 400g", price: "45000" },
    { itemCode: "SP-005", name: "Dầu ăn thực vật 1L", price: "52000" },
  ];
  const knownItems = new Set((await call("GET", "/api/catalog/items")).map((i) => i.itemCode));
  for (const item of items) {
    if (!knownItems.has(item.itemCode)) {
      await call("POST", "/api/catalog/items", {
        itemCode: item.itemCode,
        name: item.name,
        itemGroup: "Hàng hóa",
        stockUom: "Cái",
      });
      await call("POST", "/api/catalog/item-prices", {
        itemCode: item.itemCode,
        priceList: "Giá bán lẻ",
        rate: item.price,
        validFrom: "2026-01-01",
      });
    }
    console.log(`Mặt hàng: ${item.itemCode} ${item.name}`);
  }

  // Nhập kho thật (ghi sổ sinh sổ kho + GL).
  const receipts = [
    {
      date: "2026-11-03",
      warehouse: "KHO-CHINH",
      lines: [
        { item_code: "SP-001", qty: "500", basic_rate: "3500" },
        { item_code: "SP-002", qty: "400", basic_rate: "5500" },
        { item_code: "SP-003", qty: "300", basic_rate: "42000" },
      ],
    },
    {
      date: "2026-11-10",
      warehouse: "KHO-CHINH",
      lines: [
        { item_code: "SP-004", qty: "240", basic_rate: "28000" },
        { item_code: "SP-005", qty: "180", basic_rate: "36000" },
      ],
    },
    {
      date: "2026-11-17",
      warehouse: "KHO-PHU",
      lines: [
        { item_code: "SP-001", qty: "200", basic_rate: "3600" },
        { item_code: "SP-004", qty: "60", basic_rate: "28500" },
      ],
    },
  ];
  for (const r of receipts) {
    await createAndSubmit(
      "Stock Entry",
      {
        company: COMPANY,
        stock_entry_type: "Material Receipt",
        posting_date: r.date,
        remarks: MARK,
      },
      { items: r.lines.map((l) => ({ ...l, target_warehouse: r.warehouse })) },
    );
  }

  // Hóa đơn bán đã ghi sổ (VAT 10% theo mẫu thuế seed), số do server tính.
  const invoices = [
    {
      customer: "Công ty TNHH Minh Phát (demo)",
      date: "2026-11-18",
      due: "2026-12-18",
      lines: [
        { item_code: "SP-001", qty: "200", rate: "5000" },
        { item_code: "SP-003", qty: "100", rate: "65000" },
      ],
    },
    {
      customer: "Siêu thị An Bình (demo)",
      date: "2026-11-25",
      due: "2026-12-25",
      lines: [
        { item_code: "SP-004", qty: "120", rate: "45000" },
        { item_code: "SP-005", qty: "80", rate: "52000" },
      ],
    },
    {
      customer: "Công ty ABC",
      date: "2026-12-02",
      due: "2027-01-02",
      lines: [
        { item_code: "SP-002", qty: "300", rate: "8000" },
        { item_code: "SP-003", qty: "50", rate: "65000" },
      ],
    },
    {
      customer: "Nhà phân phối Thịnh Vượng (demo)",
      date: "2026-12-08",
      due: "2027-01-08",
      lines: [
        { item_code: "SP-005", qty: "100", rate: "52000" },
        { item_code: "SP-004", qty: "80", rate: "45000" },
      ],
    },
  ];
  const submitted = [];
  for (const inv of invoices) {
    const doc = await createAndSubmit(
      "Sales Invoice",
      {
        company: COMPANY,
        customer: inv.customer,
        posting_date: inv.date,
        due_date: inv.due,
        tax_template: "VAT 10%",
        remarks: MARK,
      },
      { items: inv.lines },
    );
    console.log(
      `  ${doc.name} tổng=${doc.data.grand_total} còn thu=${doc.data.outstanding_amount}`,
    );
    submitted.push(doc);
  }

  // Phiếu thu thật, tự phân bổ cho hóa đơn cũ nhất của khách.
  const payments = [
    {
      party: "Công ty TNHH Minh Phát (demo)",
      date: "2026-12-05",
      amount: "8250000",
      mode: "Chuyển khoản",
    },
    {
      party: "Siêu thị An Bình (demo)",
      date: "2026-12-09",
      amount: "5000000",
      mode: "Chuyển khoản",
    },
    { party: "Công ty ABC", date: "2026-12-10", amount: "6215000", mode: "Tiền mặt" },
  ];
  for (const p of payments) {
    const doc = await createAndSubmit("Payment Entry", {
      company: COMPANY,
      payment_type: "Receive",
      party_type: "Customer",
      party: p.party,
      posting_date: p.date,
      paid_to: "1120",
      paid_amount: p.amount,
      mode_of_payment: p.mode,
      allocate_automatically: true,
      remarks: MARK,
    });
    console.log(`  ${doc.name} thu=${p.amount} đã phân bổ=${doc.data.total_allocated_amount}`);
  }

  // Hóa đơn mới nhất còn phải thu (dashboard/aging có số thật).
  const latest = await createAndSubmit(
    "Sales Invoice",
    {
      company: COMPANY,
      customer: "Công ty TNHH Minh Phát (demo)",
      posting_date: "2026-12-11",
      due_date: "2027-01-11",
      tax_template: "VAT 10%",
      remarks: MARK,
    },
    {
      items: [
        { item_code: "SP-003", qty: "60", rate: "65000" },
        { item_code: "SP-001", qty: "100", rate: "5000" },
      ],
    },
  );
  console.log(
    `  ${latest.name} tổng=${latest.data.grand_total} còn thu=${latest.data.outstanding_amount}`,
  );

  // Tài sản demo + bút toán chi phí/vốn.
  const assets = [
    {
      asset_name: "Xe nâng điện 1.5 tấn (demo)",
      gross: "185000000",
      salvage: "18500000",
      life: 60,
      date: "2026-06-01",
      location: "Chi nhánh Hà Nội",
    },
    {
      asset_name: "Hệ thống kệ kho 6 tầng (demo)",
      gross: "64000000",
      salvage: "6400000",
      life: 60,
      date: "2026-09-01",
      location: "Chi nhánh TP. Hồ Chí Minh",
    },
    {
      asset_name: "Máy tính xách tay kế toán (demo)",
      gross: "24000000",
      salvage: "2400000",
      life: 36,
      date: "2026-10-01",
      location: "Chi nhánh Hà Nội",
    },
  ];
  for (const a of assets) {
    await createAndSubmit("Asset", {
      asset_name: a.asset_name,
      company: COMPANY,
      asset_category: "Máy móc thiết bị",
      supplier: "Nhà cung cấp XYZ",
      purchase_date: a.date,
      available_for_use_date: a.date,
      gross_purchase_amount: a.gross,
      salvage_value: a.salvage,
      useful_life_months: a.life,
      depreciation_method: "STRAIGHT_LINE",
      location: a.location,
      custodian: "Kế toán trưởng",
      remarks: MARK,
    });
  }
  // Phiếu nhập kho ghi Có TK chênh lệch kho (6422); ghi nhận hàng nhận chưa có
  // hóa đơn (3311) đúng bằng tổng giá trị nhập để lợi nhuận/phải trả có nghĩa.
  const receiptValue = receipts.reduce(
    (sum, r) => sum + r.lines.reduce((s, l) => s + Number(l.qty) * Number(l.basic_rate), 0),
    0,
  );
  const journals = [
    {
      date: "2026-11-20",
      remark: `${MARK} — hàng nhập kho chưa có hóa đơn`,
      lines: [
        { account: "6422", debit: String(receiptValue), credit: "0" },
        { account: "3311", debit: "0", credit: String(receiptValue) },
      ],
    },
    {
      date: "2026-11-01",
      remark: `${MARK} — góp vốn bổ sung`,
      lines: [
        { account: "1120", debit: "500000000", credit: "0" },
        { account: "4110", debit: "0", credit: "500000000" },
      ],
    },
    {
      date: "2026-12-01",
      remark: `${MARK} — chi phí thuê văn phòng tháng 12`,
      lines: [
        { account: "6420", debit: "18000000", credit: "0" },
        { account: "1120", debit: "0", credit: "18000000" },
      ],
    },
  ];
  for (const j of journals) {
    await createAndSubmit(
      "Journal Entry",
      {
        company: COMPANY,
        posting_date: j.date,
        voucher_type: "Journal Entry",
        remark: j.remark,
      },
      { accounts: j.lines },
    );
  }

  // Công việc demo để danh sách chứng từ có nội dung.
  const tasks = [
    {
      title: "Đối chiếu công nợ Minh Phát (demo)",
      status: "Đang làm",
      priority: "Cao",
      budget: "2000000",
    },
    {
      title: "Kiểm kê kho phụ cuối năm (demo)",
      status: "Mở",
      priority: "Trung bình",
      budget: "5000000",
    },
    {
      title: "Chốt báo cáo tài chính tháng 11 (demo)",
      status: "Hoàn thành",
      priority: "Cao",
      budget: "3000000",
    },
  ];
  for (const t of tasks) {
    await createDoc("Task", { ...t, company: COMPANY, site: "Chi nhánh Hà Nội" });
    console.log(`Công việc: ${t.title}`);
  }
  console.log("Xong dữ liệu demo dev (qua API thật).");
}

main().catch((error) => {
  console.error(`Lỗi tạo dữ liệu demo: ${error.message}`);
  process.exit(1);
});
