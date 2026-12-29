import { config } from "../config/env.js";
import {
  hasOpenPosition,
  createFuturesOrder,
  setPositionTpsl,
  updateOpenPositionTpsl,
} from "../services/coindcx/orders.js";

const PRICE_INC = 0.01;
const QTY_INC = 0.001;
const MIN_ORDER_QTY = 0.002;
const MIN_LAYER_MARGIN_INR = 9;

function roundToStep(value, step, mode = "round") {
  const factor = Math.round(1 / step);
  const scaled = value * factor;
  const rounded =
    mode === "round" ? Math.round(scaled) : mode === "ceil" ? Math.ceil(scaled) : Math.floor(scaled);
  return Number((rounded / factor).toFixed(step.toString().split(".")[1]?.length || 0));
}

function isOrderAccepted(res) {
  if (!res || res.skipped) return false;
  if (res.status === "error" || res.error) return false;
  if (Array.isArray(res)) return res.length > 0 && !res[0]?.error;
  return Boolean(res.id || res.order_id || res.data?.id);
}

async function waitForPosition(pair, attempts = 6, delayMs = 300) {
  for (let i = 0; i < attempts; i++) {
    const pos = await hasOpenPosition(pair);
    const p = pos.positions?.[0];
    if (p?.id) return p;
    if (i < attempts - 1) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  return null;
}

function pickTp4Raw(parsed) {
  const tps = Array.isArray(parsed?.take_profits) ? parsed.take_profits : [];
  if (tps.length >= 4) return Number(tps[tps.length - 2]);
  if (tps.length) return Number(tps[tps.length - 1]);
  return NaN;
}

export async function executeTwoLayerPlan({ doc, parsed, offset = 6, runtimeState }) {
  const t0 = Date.now();
  const plan = doc.layerPlan;
  if (!plan) return { ok: false, status: "REJECTED", reason: "MISSING_LAYER_PLAN" };

  if (runtimeState.killSwitch) {
    return { ok: false, status: "REJECTED", reason: "KILL_SWITCH_ACTIVE" };
  }

  const posCheck = await hasOpenPosition(config.coindcx.symbol);
  if (posCheck.open) {
    return { ok: false, status: "REJECTED", reason: "POSITION_ALREADY_OPEN" };
  }

  const side = parsed.direction === "BUY" ? "buy" : "sell";
  const leverage = Number(config.risk.leverage || 90);
  const usdtInrRate = Number(process.env.USDT_INR_RATE || 106);
  const effOffset = Number.isFinite(Number(offset)) ? Number(offset) : 6;

  const refPrice = Number(
    runtimeState.latestOffset?.coindcxPrice ||
      (parsed.entry?.min != null ? parsed.entry.min + effOffset : null) ||
      3600
  );

  const l1Margin = Number(plan.layer1?.margin ?? plan.totalMargin * 0.7 ?? 0);
  const l2Margin = Number(plan.layer2?.margin ?? plan.totalMargin * 0.3 ?? 0);

  const l1Qty = roundToStep(((l1Margin / usdtInrRate) * leverage) / Math.max(refPrice, 1), QTY_INC, "floor");
  if (l1Qty < MIN_ORDER_QTY || l1Margin < MIN_LAYER_MARGIN_INR) {
    return {
      ok: false,
      status: "REJECTED",
      reason: `L1_BELOW_REAL_MIN (qty=${l1Qty}, marginINR=${l1Margin})`,
    };
  }

  // Price-based SL & TP directly on CoinDCX scale (signal price + static offset 6, NO ROE %)
  const rawSl = Number(parsed?.stop_loss);
  const rawTp4 = Number.isFinite(Number(doc.selectedTp)) ? Number(doc.selectedTp) : pickTp4Raw(parsed);

  const stopLossPrice = Number.isFinite(rawSl) && rawSl > 0
    ? roundToStep(rawSl + effOffset, PRICE_INC, "round")
    : null;
  const takeProfitPrice = Number.isFinite(rawTp4) && rawTp4 > 0
    ? roundToStep(rawTp4 + effOffset, PRICE_INC, "round")
    : null;

  const orders = [];
  const tOrderStart = Date.now();
  const l1Res = await createFuturesOrder({
    side,
    orderType: "market_order",
    totalQuantity: l1Qty,
    leverage,
    marginCurrencyShortName: "INR",
    notification: process.env.COINDCX_ORDER_NOTIFICATION || "email_notification",
  });
  const tOrderEnd = Date.now();
  orders.push({ layer: 1, type: "MARKET", qty: l1Qty, latencyMs: tOrderEnd - tOrderStart, response: l1Res });

  if (!config.tradingEnabled) {
    return {
      ok: true,
      status: "VALIDATED",
      reason: "TRADING_DISABLED_DRY_RUN",
      orders,
      tpsl: { stopLoss: stopLossPrice, takeProfit: takeProfitPrice, verified: false },
    };
  }

  if (!isOrderAccepted(l1Res)) {
    return {
      ok: false,
      status: "ENTRY_FAILED",
      reason: "MARKET_ORDER_REJECTED",
      orders,
    };
  }

  // Layer 2 LIMIT order (30% margin) at favorable entry anchor + offset
  const rawEntryAnchor =
    side === "sell"
      ? (parsed.entry?.min ?? parsed.entry?.max)
      : (parsed.entry?.max ?? parsed.entry?.min);
  const l2Price =
    Number.isFinite(Number(plan.layer2?.price)) && Number(plan.layer2.price) > 0
      ? roundToStep(Number(plan.layer2.price), PRICE_INC, "round")
      : Number.isFinite(Number(rawEntryAnchor))
        ? roundToStep(Number(rawEntryAnchor) + effOffset, PRICE_INC, "round")
        : null;

  const l2Qty = l2Price
    ? roundToStep(((l2Margin / usdtInrRate) * leverage) / Math.max(l2Price, 1), QTY_INC, "floor")
    : 0;

  if (l2Price && l2Qty >= MIN_ORDER_QTY && l2Margin >= MIN_LAYER_MARGIN_INR) {
    const l2Res = await createFuturesOrder({
      side,
      orderType: "limit_order",
      price: l2Price,
      totalQuantity: l2Qty,
      leverage,
      marginCurrencyShortName: "INR",
      notification: process.env.COINDCX_ORDER_NOTIFICATION || "email_notification",
    });
    orders.push({ layer: 2, type: "LIMIT", price: l2Price, qty: l2Qty, response: l2Res });
  }

  const position = await waitForPosition(config.coindcx.symbol);
  const tPos = Date.now();
  if (!position?.id) {
    return {
      ok: false,
      status: "ENTRY_PENDING",
      reason: "POSITION_NOT_YET_CONFIRMED_FOR_TPSL",
      orders,
      tpsl: { stopLoss: stopLossPrice, takeProfit: takeProfitPrice, verified: false },
    };
  }

  let tpslRes = null;
  let verified = false;
  if (stopLossPrice && takeProfitPrice) {
    tpslRes = await setPositionTpsl({
      positionId: position.id,
      stopLossPrice,
      takeProfitPrice,
    });
    verified = Boolean(tpslRes && !tpslRes.skipped && !tpslRes.error && tpslRes.ok !== false);
  }

  // Watch briefly for L2 limit fill and re-sync SL/TP if position qty grows
  const initialQty = Math.abs(Number(position.active_pos || position.size || l1Qty));
  let resyncRes = null;
  for (let i = 0; i < 4; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const cur = await hasOpenPosition(config.coindcx.symbol);
    const curPos = cur.positions?.[0];
    if (!curPos) break;
    const curQty = Math.abs(Number(curPos.active_pos || curPos.size || 0));
    if (curQty > initialQty + 1e-6 && stopLossPrice && takeProfitPrice) {
      resyncRes = await updateOpenPositionTpsl({
        pair: config.coindcx.symbol,
        stopLossPrice,
        takeProfitPrice,
      });
      orders.push({ layer: "L2_FILL_TPSL_RESYNC", qty: curQty, response: resyncRes });
      break;
    }
  }

  console.log(
    `[exec] msg=${doc.telegramMsgId} side=${side} l1Qty=${l1Qty} l2Qty=${l2Qty} sl=${stopLossPrice} tp4=${takeProfitPrice} orderMs=${tOrderEnd - tOrderStart} posMs=${tPos - tOrderEnd} totalMs=${Date.now() - t0}`
  );

  return {
    ok: true,
    status: verified ? "SL_TP_VERIFIED" : "ENTRY_OPEN_TPSL_PENDING",
    reason: verified ? null : "TPSL_SKIPPED_OR_INVALID",
    orders,
    tpsl: {
      stopLoss: stopLossPrice,
      takeProfit: takeProfitPrice,
      offsetApplied: effOffset,
      verified,
      response: tpslRes,
      resyncResponse: resyncRes,
    },
  };
}
