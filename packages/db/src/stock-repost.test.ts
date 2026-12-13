import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyChartTemplate, createAccount, listAccounts } from "./accounts.js";
import { listGLEntries } from "./gl.js";
import { createItem } from "./items.js";
import { migrate } from "./migrate.js";
import { getBin, listStockLedger } from "./stock.js";
import { postStockWithRepost, REPOST_SYNC_LIMIT, type StockRepostInput } from "./stock-repost.js";
import { listStockRepostJobs, processStockRepostJobs } from "./stock-repost-jobs.js";
import { withTenant } from "./tenant.js";
import { createWarehouse } from "./warehouse.js";
import "./period.js";

describe("M6-T04 repost backdated §4.7", () => {
  let db: TestDatabase;
  let tenantId = "";
  let companyId = "";
  let warehouseId = "";
  const accounts: Record<string, string> = {};
  const items: Record<string, string> = {};
  let itemSeq = 0;

  async function newItem(method = "MOVING_AVERAGE"): Promise<string> {
    itemSeq += 1;
    const code = `RP-${itemSeq}`;
    const item = await withTenant(db.pool, tenantId, (c) =>
      createItem(c, tenantId, { itemCode: code, name: code, valuationMethod: method }),
    );
    items[code] = item.id;
    return item.id;
  }
  const move = (
    itemId: string,
    day: number,
    qty: string,
    rate?: string,
    counter = "3311",
  ): StockRepostInput => ({
    companyId,
    itemId,
    warehouseId,
    actualQty: qty,
    ...(rate ? { incomingRate: rate } : {}),
    postingDatetime: `2026-03-0${day}T08:00:00+07:00`,
    voucherType: "Stock Entry",
    voucherId: `SE-${itemId.slice(0, 4)}-${day}-${qty}`,
    counterAccountId: accounts[counter] ?? "",
    stockAccountId: accounts["1560"] ?? "",
  });
  const post = (input: StockRepostInput, threshold?: number) =>
    withTenant(db.pool, tenantId, (c) =>
      postStockWithRepost(
        c,
        tenantId,
        input,
        threshold === undefined ? undefined : { syncLimit: threshold },
      ),
    );
  const bin = (itemId: string) =>
    withTenant(db.pool, tenantId, (c) => getBin(c, tenantId, itemId, warehouseId));
  const ledger = (itemId: string) =>
    withTenant(db.pool, tenantId, (c) => listStockLedger(c, tenantId, { itemId, warehouseId }));

  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
    const t = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('T') RETURNING id",
    );
    tenantId = t.rows[0]?.id ?? "";
    await withTenant(db.pool, tenantId, async (c) => {
      const comp = await c.query<{ id: string }>(
        "INSERT INTO company (tenant_id,name,abbr) VALUES ($1,'Công ty A','CTA') RETURNING id",
        [tenantId],
      );
      companyId = comp.rows[0]?.id ?? "";
      await applyChartTemplate(c, tenantId, companyId);
      await createAccount(c, tenantId, {
        companyId,
        accountNumber: "3311",
        name: "Hàng nhận chưa có hóa đơn",
        rootType: "Liability",
        accountType: "Stock Received But Not Billed",
      });
      await createAccount(c, tenantId, {
        companyId,
        accountNumber: "6422",
        name: "Chênh lệch điều chỉnh kho",
        rootType: "Expense",
        accountType: "Stock Adjustment",
      });
      for (const a of await listAccounts(c, tenantId, companyId)) {
        accounts[a.accountNumber] = a.id;
      }
      await c.query(
        `UPDATE company SET stock_account_id=$2, cogs_account_id=$3,
           srbnb_account_id=$4, stock_adjustment_account_id=$5
         WHERE tenant_id=$1 AND id=$6`,
        [
          tenantId,
          accounts["1560"],
          accounts["6320"],
          accounts["3311"],
          accounts["6422"],
          companyId,
        ],
      );
      const root = await createWarehouse(c, tenantId, {
        companyId,
        name: "Tất cả kho",
        code: "ALL",
        isGroup: true,
      });
      warehouseId = (
        await createWarehouse(c, tenantId, {
          companyId,
          name: "Kho chính",
          code: "KHO-CHINH",
          parentId: root.id,
        })
      ).id;
    });
  }, 180_000);
  afterAll(async () => {
    await db.stop();
  });

  it("T-STK-3: nhập lùi day2 10@120 sau xuất day3 → cost 550, GL COGS +50, tồn 15/1650", async () => {
    const itemId = await newItem();
    await post(move(itemId, 1, "10", "100"));
    const out = await post(move(itemId, 3, "-5", undefined, "6320"));
    expect(out.status).toBe("posted");
    if (out.status === "posted") expect(out.entry.cost).toBe("500");
    const back = await post(move(itemId, 2, "10", "120"));
    expect(back.status).toBe("posted");
    if (back.status !== "posted") throw new Error("phải posted");
    expect(back.entry).toMatchObject({
      qtyAfterTransaction: "20",
      stockValue: "2200",
      valuationRate: "110",
    });
    expect(back.adjustments).toHaveLength(1);
    expect(back.adjustments[0]).toMatchObject({
      oldCost: "500",
      newCost: "550",
      delta: "50",
    });
    expect(await bin(itemId)).toMatchObject({
      actualQty: "15",
      stockValue: "1650",
      valuationRate: "110",
    });
    const entries = await ledger(itemId);
    expect(entries.map((e) => [e.actualQty, e.qtyAfterTransaction, e.stockValue])).toEqual([
      ["10", "10", "1000"],
      ["10", "20", "2200"],
      ["-5", "15", "1650"],
    ]);
    expect(entries[2]?.cost).toBe("550");
    // GL: COGS Dr 500+50=550; Stock ròng Dr 1650; SRBNB Cr 2200. Cân bằng.
    const gl = await withTenant(db.pool, tenantId, (c) =>
      listGLEntries(c, tenantId, { companyId }),
    );
    const byAccount = new Map<string, { debit: number; credit: number }>();
    for (const e of gl) {
      const cur = byAccount.get(e.accountId) ?? { debit: 0, credit: 0 };
      cur.debit += Number(e.debit);
      cur.credit += Number(e.credit);
      byAccount.set(e.accountId, cur);
    }
    expect(byAccount.get(accounts["6320"] ?? "")).toEqual({ debit: 550, credit: 0 });
    expect(byAccount.get(accounts["1560"] ?? "")).toEqual({ debit: 2200, credit: 550 });
    expect(byAccount.get(accounts["3311"] ?? "")).toEqual({ debit: 0, credit: 2200 });
    // SLE gốc không bị sửa: correction là bản ghi append-only riêng.
    const raw = await withTenant(db.pool, tenantId, (c) =>
      c.query<{
        stock_value_difference: string;
      }>(
        `SELECT stock_value_difference::text FROM stock_ledger_entry
       WHERE tenant_id=$1 AND item_id=$2 AND actual_qty=-5`,
        [tenantId, itemId],
      ),
    );
    expect(raw.rows[0]?.stock_value_difference).toBe("-500");
    await expect(
      withTenant(db.pool, tenantId, (c) =>
        c.query("UPDATE stock_repost_correction SET cost=0 WHERE tenant_id=$1", [tenantId]),
      ),
    ).rejects.toThrow(/append-only/);
  });

  it("FIFO repost: nhập lùi rẻ hơn làm giá xuất đổi, layer cuối khớp", async () => {
    const itemId = await newItem("FIFO");
    await post(move(itemId, 1, "10", "120"));
    const out = await post(move(itemId, 3, "-10", undefined, "6320"));
    if (out.status === "posted") expect(out.entry.cost).toBe("1200");
    const back = await post(move(itemId, 2, "10", "100"));
    if (back.status !== "posted") throw new Error("phải posted");
    // Chuỗi đúng: 10@120, 10@100, xuất 10 lấy layer cũ nhất 120 → cost vẫn 1200.
    expect(back.adjustments).toHaveLength(0);
    expect(await bin(itemId)).toMatchObject({ actualQty: "10", stockValue: "1000" });
    const back2 = await post({
      ...move(itemId, 1, "10", "50"),
      postingDatetime: "2026-02-28T08:00:00+07:00",
      voucherId: "SE-FIFO-EARLY",
    });
    if (back2.status !== "posted") throw new Error("phải posted");
    // Lớp sớm nhất 10@50 bị xuất → cost 500, chênh -700.
    expect(back2.adjustments[0]).toMatchObject({ oldCost: "1200", newCost: "500", delta: "-700" });
    expect(await bin(itemId)).toMatchObject({ actualQty: "20", stockValue: "2200" });
  });

  it("xuất lùi làm tồn âm giữa chừng → INSUFFICIENT_STOCK, rollback toàn bộ", async () => {
    const itemId = await newItem();
    await post(move(itemId, 1, "10", "100"));
    await post(move(itemId, 3, "-10", undefined, "6320"));
    await expect(post(move(itemId, 2, "-5", undefined, "6320"))).rejects.toMatchObject({
      code: "INSUFFICIENT_STOCK",
    });
    expect(await bin(itemId)).toMatchObject({ actualQty: "0", stockValue: "0" });
    expect(await ledger(itemId)).toHaveLength(2);
  });

  it("property: chèn thứ tự ngẫu nhiên = tính tuần tự theo thời gian", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            receipt: fc.boolean(),
            qty: fc.integer({ min: 1, max: 9 }),
            rate: fc.integer({ min: 50, max: 200 }),
          }),
          { minLength: 4, maxLength: 8 },
        ),
        fc.array(fc.nat(), { minLength: 8, maxLength: 8 }),
        async (raw, shuffleKeys) => {
          // Dựng chuỗi hợp lệ theo thời gian: xuất không vượt tồn tại thời điểm đó.
          let onHand = 0;
          const moves = raw.map((m, i) => {
            const isReceipt = m.receipt || onHand === 0;
            const qty = isReceipt ? m.qty : Math.min(m.qty, onHand);
            onHand += isReceipt ? qty : -qty;
            return {
              day: i + 1,
              qty: String(isReceipt ? qty : -qty),
              rate: isReceipt ? String(m.rate) : undefined,
              counter: isReceipt ? "3311" : "6320",
            };
          });
          const sequential = await newItem();
          for (const m of moves) await post(move(sequential, m.day, m.qty, m.rate, m.counter));
          const shuffledItem = await newItem();
          // Thứ tự chèn ngẫu nhiên khả thi: tập đã chèn luôn có tồn theo
          // thời gian không âm (xuất lùi làm âm giữa chừng bị chặn §4.7-4).
          const remaining = moves.map((m, i) => ({ m, k: shuffleKeys[i] ?? i }));
          const inserted: typeof moves = [];
          const order: typeof moves = [];
          while (remaining.length > 0) {
            remaining.sort((a, b) => a.k - b.k);
            const idx = remaining.findIndex(({ m }) => {
              const subset = [...inserted, m].sort((a, b) => a.day - b.day);
              let cum = 0;
              return subset.every((x) => (cum += Number(x.qty)) >= 0);
            });
            const picked = remaining.splice(idx === -1 ? 0 : idx, 1)[0];
            if (!picked) break;
            inserted.push(picked.m);
            order.push(picked.m);
          }
          for (const m of order) {
            await post({
              ...move(shuffledItem, m.day, m.qty, m.rate, m.counter),
              voucherId: `SE-SHUF-${shuffledItem.slice(0, 6)}-${m.day}`,
            });
          }
          const [a, b] = [await bin(sequential), await bin(shuffledItem)];
          expect(b).toMatchObject({
            actualQty: a?.actualQty,
            stockValue: a?.stockValue,
            valuationRate: a?.valuationRate,
          });
          const costs = async (id: string) =>
            (await ledger(id)).map((e) => [e.actualQty, e.cost, e.stockValue]);
          expect(await costs(shuffledItem)).toEqual(await costs(sequential));
        },
      ),
      { numRuns: 12 },
    );
  }, 120_000);

  it("> ngưỡng entry bị ảnh hưởng → job reposting, xử lý nền xong khớp", async () => {
    expect(REPOST_SYNC_LIMIT).toBe(500);
    const itemId = await newItem();
    await post(move(itemId, 1, "10", "100"));
    await post(move(itemId, 3, "-5", undefined, "6320"));
    await post(move(itemId, 4, "-2", undefined, "6320"));
    const queued = await post(move(itemId, 2, "10", "120"), 1);
    expect(queued.status).toBe("reposting");
    if (queued.status !== "reposting") throw new Error("phải reposting");
    expect(queued.affectedCount).toBe(2);
    // Chưa áp dụng: tồn vẫn 3 / 300 cho tới khi job chạy.
    expect(await bin(itemId)).toMatchObject({ actualQty: "3", stockValue: "300" });
    const jobs = await withTenant(db.pool, tenantId, (c) =>
      listStockRepostJobs(c, tenantId, { status: "reposting" }),
    );
    expect(jobs.some((j) => j.id === queued.jobId)).toBe(true);
    const processed = await processStockRepostJobs(db.pool, tenantId);
    expect(processed.done).toBeGreaterThanOrEqual(1);
    // Chuỗi: 10@100, +10@120 (rate110), -5 cost550, -2 cost220 → 13 / 1430.
    expect(await bin(itemId)).toMatchObject({
      actualQty: "13",
      stockValue: "1430",
      valuationRate: "110",
    });
    const after = await withTenant(db.pool, tenantId, (c) => listStockRepostJobs(c, tenantId, {}));
    expect(after.find((j) => j.id === queued.jobId)?.status).toBe("done");
  });
});
