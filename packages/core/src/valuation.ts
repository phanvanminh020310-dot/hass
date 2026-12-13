import { KernelError } from "./errors.js";
import { Decimal } from "./money.js";

/**
 * Định giá kho thuần (§4.7): MOVING_AVERAGE và FIFO, Decimal (P3),
 * không import DB/HTTP/React. Trạng thái vào/ra là chuỗi decimal.
 * Bất biến: qty về 0 thì value về 0 (chênh lệch được hấp thụ vào
 * stock_value_difference); FIFO khi tồn không âm: Σ layer qty = qty,
 * Σ layer value = value. Xuất vượt tồn bị chặn INSUFFICIENT_STOCK
 * trừ khi allowNegativeStock (phần vượt tính theo rate hiện tại).
 */
export type ValuationMethod = "MOVING_AVERAGE" | "FIFO";

export interface StockLayerState {
  qty: string; rate: string; receiptLedgerId: string | null;
}
export interface StockState {
  qty: string; value: string; rate: string; layers: StockLayerState[];
}
export interface StockMovement {
  /** Số lượng có dấu: dương = nhập, âm = xuất. */
  actualQty: string;
  /** Giá nhập, bắt buộc khi actualQty > 0. */
  incomingRate?: string;
  /**
   * Giá xuất áp đặt (đảo chứng từ nhập ở MOVING_AVERAGE; phần vượt layer
   * ở FIFO). Bỏ trống thì giá xuất = valuation rate / layer cũ nhất.
   */
  outgoingRate?: string;
  allowNegativeStock?: boolean;
  /** SLE của lần nhập tạo layer FIFO (để tầng DB đồng bộ stock_layer). */
  receiptLedgerId?: string;
}
export interface StockMovementResult {
  state: StockState;
  stockValueDifference: string;
  valuationRate: string;
  /** Giá vốn khi xuất (dương); nhập = "0". */
  cost: string;
}

export function emptyStockState(): StockState {
  return { qty: "0", value: "0", rate: "0", layers: [] };
}

function parse(value: string, label: string): Decimal {
  let parsed: Decimal;
  try {
    parsed = new Decimal(value);
  } catch {
    throw new KernelError("VALIDATION", `${label} không phải số hợp lệ: ${value}`);
  }
  if (!parsed.isFinite()) {
    throw new KernelError("VALIDATION", `${label} phải là số hữu hạn: ${value}`);
  }
  return parsed;
}

function receipt(
  state: StockState, qty: Decimal, movement: StockMovement, method: ValuationMethod,
): StockMovementResult {
  if (movement.incomingRate === undefined) {
    throw new KernelError("VALIDATION", "Nhập kho phải có giá nhập (incoming_rate)",
      { incoming_rate: "Bắt buộc khi nhập" });
  }
  const rate = parse(movement.incomingRate, "Giá nhập");
  if (rate.lt(0)) {
    throw new KernelError("VALIDATION", "Giá nhập không được âm",
      { incoming_rate: "Không được âm" });
  }
  const qtyBefore = new Decimal(state.qty);
  const valueBefore = new Decimal(state.value);
  const qtyAfter = qtyBefore.plus(qty);
  const valueAfter = qtyAfter.isZero()
    ? new Decimal(0)
    : valueBefore.plus(qty.times(rate));
  const layers = state.layers.map((l) => ({ ...l }));
  if (method === "FIFO" && qtyAfter.gt(0)) {
    // Tồn đang âm thì phần nhập bù âm trước, layer chỉ ghi phần dương còn lại.
    const layerQty = qtyBefore.lt(0) ? qtyAfter : qty;
    layers.push({
      qty: layerQty.toString(), rate: rate.toString(),
      receiptLedgerId: movement.receiptLedgerId ?? null,
    });
  }
  const rateAfter = qtyAfter.isZero() ? rate : valueAfter.div(qtyAfter);
  return {
    state: {
      qty: qtyAfter.toString(), value: valueAfter.toString(),
      rate: rateAfter.toString(), layers,
    },
    stockValueDifference: valueAfter.minus(valueBefore).toString(),
    valuationRate: rateAfter.toString(),
    cost: "0",
  };
}

function issue(
  state: StockState, outQty: Decimal, movement: StockMovement, method: ValuationMethod,
): StockMovementResult {
  const qtyBefore = new Decimal(state.qty);
  const valueBefore = new Decimal(state.value);
  const rateBefore = new Decimal(state.rate);
  if (outQty.gt(qtyBefore) && !movement.allowNegativeStock) {
    throw new KernelError("INSUFFICIENT_STOCK",
      `Tồn kho không đủ: còn ${qtyBefore.toString()}, xuất ${outQty.toString()}`,
      { actual_qty: `Tồn còn ${qtyBefore.toString()}` });
  }
  const override = movement.outgoingRate === undefined
    ? null : parse(movement.outgoingRate, "Giá xuất");
  if (override !== null && override.lt(0)) {
    throw new KernelError("VALIDATION", "Giá xuất không được âm",
      { outgoing_rate: "Không được âm" });
  }
  let cost: Decimal;
  let layers = state.layers.map((l) => ({ ...l }));
  if (method === "FIFO") {
    cost = new Decimal(0);
    let remaining = outQty;
    const lastRate = layers.length > 0
      ? new Decimal(layers[layers.length - 1]?.rate ?? "0") : rateBefore;
    const kept: StockLayerState[] = [];
    for (const layer of layers) {
      const layerQty = new Decimal(layer.qty);
      if (remaining.isZero()) { kept.push(layer); continue; }
      const taken = Decimal.min(layerQty, remaining);
      cost = cost.plus(taken.times(layer.rate));
      remaining = remaining.minus(taken);
      if (layerQty.gt(taken)) {
        kept.push({ ...layer, qty: layerQty.minus(taken).toString() });
      }
    }
    layers = kept;
    if (remaining.gt(0)) cost = cost.plus(remaining.times(override ?? lastRate));
  } else {
    const unitRate = override
      ?? (qtyBefore.gt(0) ? valueBefore.div(qtyBefore) : rateBefore);
    cost = outQty.times(unitRate);
  }
  const qtyAfter = qtyBefore.minus(outQty);
  // Xuất hết: giá vốn = toàn bộ giá trị còn lại để value về đúng 0 (§4.7).
  if (qtyAfter.isZero()) cost = valueBefore;
  const valueAfter = qtyAfter.isZero()
    ? new Decimal(0) : valueBefore.minus(cost);
  const rateAfter = qtyAfter.isZero() ? rateBefore : valueAfter.div(qtyAfter);
  return {
    state: {
      qty: qtyAfter.toString(), value: valueAfter.toString(),
      rate: rateAfter.toString(), layers,
    },
    stockValueDifference: valueAfter.minus(valueBefore).toString(),
    valuationRate: rateAfter.toString(),
    cost: cost.toString(),
  };
}

export function applyStockMovement(
  state: StockState, movement: StockMovement, method: ValuationMethod,
): StockMovementResult {
  const actualQty = parse(movement.actualQty, "Số lượng");
  if (actualQty.isZero()) {
    throw new KernelError("VALIDATION", "Số lượng giao dịch kho không được bằng 0",
      { actual_qty: "Khác 0" });
  }
  return actualQty.gt(0)
    ? receipt(state, actualQty, movement, method)
    : issue(state, actualQty.negated(), movement, method);
}
