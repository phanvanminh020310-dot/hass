import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { Decimal } from "./money.js";
import {
  applyStockMovement, emptyStockState,
  type StockState, type ValuationMethod,
} from "./valuation.js";

const receipt = (s: StockState, qty: string, rate: string, m: ValuationMethod) =>
  applyStockMovement(s, { actualQty: qty, incomingRate: rate }, m);
const issue = (s: StockState, qty: string, m: ValuationMethod, allowNegativeStock = false) =>
  applyStockMovement(s, { actualQty: `-${qty}`, allowNegativeStock }, m);

describe("M6-T02 valuation core §4.7", () => {
  it("T-STK-1 moving average: 10@100, 10@120, xuất 5 cost 550, nhập 5@130 rate 115 value 2300", () => {
    let r = receipt(emptyStockState(), "10", "100", "MOVING_AVERAGE");
    expect(r.state).toMatchObject({ qty: "10", value: "1000", rate: "100" });
    r = receipt(r.state, "10", "120", "MOVING_AVERAGE");
    expect(r.state).toMatchObject({ qty: "20", value: "2200", rate: "110" });
    r = issue(r.state, "5", "MOVING_AVERAGE");
    expect(r.cost).toBe("550");
    expect(r.stockValueDifference).toBe("-550");
    expect(r.state).toMatchObject({ qty: "15", value: "1650", rate: "110" });
    r = receipt(r.state, "5", "130", "MOVING_AVERAGE");
    expect(r.state).toMatchObject({ qty: "20", value: "2300", rate: "115" });
    expect(r.valuationRate).toBe("115");
  });

  it("T-STK-2 FIFO: layers [10@100, 10@120], xuất 15 cost 1600, còn 5@120 = 600", () => {
    let r = receipt(emptyStockState(), "10", "100", "FIFO");
    r = receipt(r.state, "10", "120", "FIFO");
    expect(r.state.layers).toEqual([
      { qty: "10", rate: "100", receiptLedgerId: null },
      { qty: "10", rate: "120", receiptLedgerId: null },
    ]);
    r = issue(r.state, "15", "FIFO");
    expect(r.cost).toBe("1600");
    expect(r.state.qty).toBe("5");
    expect(r.state.value).toBe("600");
    expect(r.state.rate).toBe("120");
    expect(r.state.layers).toEqual([{ qty: "5", rate: "120", receiptLedgerId: null }]);
  });

  it("xuất vượt tồn → INSUFFICIENT_STOCK; allowNegativeStock xuất theo rate hiện tại", () => {
    const s = receipt(emptyStockState(), "10", "100", "MOVING_AVERAGE").state;
    expect(() => issue(s, "15", "MOVING_AVERAGE")).toThrow(
      expect.objectContaining({ code: "INSUFFICIENT_STOCK" }));
    const neg = issue(s, "15", "MOVING_AVERAGE", true);
    expect(neg.cost).toBe("1500");
    expect(neg.state).toMatchObject({ qty: "-5", value: "-500", rate: "100" });
    // Nhập bù đúng phần âm: qty về 0 thì value về 0 (hấp thụ chênh giá)
    const back = receipt(neg.state, "5", "120", "MOVING_AVERAGE");
    expect(back.state).toMatchObject({ qty: "0", value: "0", rate: "120" });
    expect(back.stockValueDifference).toBe("500");
  });

  it("FIFO allowNegativeStock: phần vượt layer tính theo rate cuối", () => {
    let s = receipt(emptyStockState(), "10", "100", "FIFO").state;
    s = receipt(s, "10", "120", "FIFO").state;
    const r = issue(s, "25", "FIFO", true);
    expect(r.cost).toBe("2800"); // 10*100 + 10*120 + 5*120
    expect(r.state).toMatchObject({ qty: "-5", value: "-600" });
    expect(r.state.layers).toEqual([]);
  });

  it("xuất hết tồn: value về đúng 0 dù rate trung bình lặp vô hạn", () => {
    let s = receipt(emptyStockState(), "1", "100", "MOVING_AVERAGE").state;
    s = receipt(s, "2", "0", "MOVING_AVERAGE").state;
    expect(s).toMatchObject({ qty: "3", value: "100" });
    const r = issue(s, "3", "MOVING_AVERAGE");
    expect(r.cost).toBe("100");
    expect(r.state).toMatchObject({ qty: "0", value: "0" });
  });

  it("validate: qty 0, nhập thiếu rate, rate âm bị chặn VALIDATION", () => {
    const s = emptyStockState();
    expect(() => applyStockMovement(s, { actualQty: "0" }, "FIFO")).toThrow(
      expect.objectContaining({ code: "VALIDATION" }));
    expect(() => applyStockMovement(s, { actualQty: "5" }, "FIFO")).toThrow(
      expect.objectContaining({ code: "VALIDATION" }));
    expect(() => receipt(s, "5", "-1", "FIFO")).toThrow(
      expect.objectContaining({ code: "VALIDATION" }));
  });

  it("property 1000 mẫu: Σ layer value = stock_value (FIFO), qty/value không âm, bảo toàn Σdiff sai số <1e-6, xuất hết về 0", () => {
    const step = fc.record({
      isReceipt: fc.boolean(),
      qtyTenths: fc.integer({ min: 1, max: 200 }),
      rateCents: fc.integer({ min: 0, max: 100_000 }),
    });
    fc.assert(fc.property(
      fc.constantFrom<ValuationMethod>("MOVING_AVERAGE", "FIFO"),
      fc.array(step, { minLength: 1, maxLength: 30 }),
      (method, steps) => {
        let state = emptyStockState();
        let sumDiff = new Decimal(0);
        for (const st of steps) {
          const qty = new Decimal(st.qtyTenths).div(10);
          if (st.isReceipt || new Decimal(state.qty).isZero()) {
            const rate = new Decimal(st.rateCents).div(100);
            const r = receipt(state, qty.toString(), rate.toString(), method);
            sumDiff = sumDiff.plus(r.stockValueDifference);
            state = r.state;
          } else {
            const out = Decimal.min(qty, state.qty);
            const r = issue(state, out.toString(), method);
            expect(new Decimal(r.cost).gte(0)).toBe(true);
            sumDiff = sumDiff.plus(r.stockValueDifference);
            state = r.state;
          }
          expect(new Decimal(state.qty).gte(0)).toBe(true);
          expect(new Decimal(state.value).gte(0)).toBe(true);
          // Giá vốn bình quân chia lặp vô hạn: Σdiff bảo toàn trong sai số
          // Decimal precision 40, nhỏ hơn nhiều ngưỡng GL 4dp (M6-X1).
          expect(sumDiff.minus(state.value).abs().lt("0.000001")).toBe(true);
          if (new Decimal(state.qty).isZero()) {
            expect(new Decimal(state.value).isZero()).toBe(true);
          }
          if (method === "FIFO") {
            const layerQty = state.layers.reduce(
              (a, l) => a.plus(l.qty), new Decimal(0));
            const layerValue = state.layers.reduce(
              (a, l) => a.plus(new Decimal(l.qty).times(l.rate)), new Decimal(0));
            expect(layerQty.equals(state.qty)).toBe(true);
            expect(layerValue.equals(state.value)).toBe(true);
          }
        }
        if (new Decimal(state.qty).gt(0)) {
          const r = issue(state, state.qty, method);
          expect(r.state.qty).toBe("0");
          expect(r.state.value).toBe("0");
          expect(r.state.layers).toEqual([]);
        }
      },
    ), { numRuns: 1000, seed: 42 });
  }, 30_000);
});
