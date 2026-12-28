import { config } from "../config/env.js";
import { hasOpenPosition, createFuturesOrder, setPositionTpsl } from "../services/coindcx/orders.js";

const PRICE_INC = 0.01;
const QTY_INC = 0.001;
const MIN_ORDER_QTY = 0.002;
const MIN_LAYER_MARGIN_INR = 9;

function roundToStep(value, step, mode = "floor") {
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

async function waitForPositionId(pair, attempts = 4, delayMs = 750) {
  for (let i = 0; i < attempts; i++) {
    const pos = await hasOpenPosition(pair);
    const id = pos.positions?.[0]?.id;
    if (id) return id;
    if (i < attempts - 1) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  return null;
}

export async function executeTwoLayerPlan({ doc, parsed, offset, runtimeState }) {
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
  const adjustedSl = roundToStep(parsed.stop_loss + offset, PRICE_INC, "round");
  const adjustedTp = roundToStep(doc.selectedTp, PRICE_INC, "round");

  const anchorEntry =
    parsed.direction === "SELL"
      ? Number(parsed.entry.min) + offset
      : Number(parsed.entry.max) + offset;
  const refPrice = roundToStep(Number(plan.layer2?.price || anchorEntry), PRICE_INC, "round");

  const leverage = Number(config.risk.leverage);
  const usdtInrRate = Number(process.env.USDT_INR_RATE || 106);

  const layer1Qty = roundToStep(((plan.layer1.margin / usdtInrRate) * leverage) / Math.max(refPrice, 1), QTY_INC, "floor");
  const layer2Qty = roundToStep(((plan.layer2.margin / usdtInrRate) * leverage) / Math.max(refPrice, 1), QTY_INC, "floor");

  if (layer1Qty < MIN_ORDER_QTY || Number(plan.layer1.margin) < MIN_LAYER_MARGIN_INR) {
    return {
      ok: false,
      status: "REJECTED",
      reason: `LAYER1_BELOW_REAL_MIN (qty=${layer1Qty}, marginINR=${plan.layer1.margin})`,
    };
  }

  if (layer2Qty < MIN_ORDER_QTY || Number(plan.layer2.margin) < MIN_LAYER_MARGIN_INR) {
    return {
      ok: false,
      status: "REJECTED",
      reason: `LAYER2_BELOW_REAL_MIN (qty=${layer2Qty}, marginINR=${plan.layer2.margin})`,
    };
  }

  const results = [];

  const l1Res = await createFuturesOrder({
    side,
    orderType: "market_order",
    totalQuantity: layer1Qty,
    leverage,
    marginCurrencyShortName: "INR",
  });
  results.push({ layer: 1, type: "MARKET", qty: layer1Qty, response: l1Res });

  if (!config.tradingEnabled) {
    return {
      ok: true,
      status: "VALIDATED",
      reason: "TRADING_DISABLED_DRY_RUN",
      orders: results,
      tpsl: { stopLoss: adjustedSl, takeProfit: adjustedTp, verified: false },
    };
  }

  if (!isOrderAccepted(l1Res)) {
    return {
      ok: false,
      status: "ENTRY_FAILED",
      reason: "LAYER1_MARKET_REJECTED",
      orders: results,
    };
  }

  const l2Res = await createFuturesOrder({
    side,
    orderType: "limit_order",
    price: refPrice,
    totalQuantity: layer2Qty,
    leverage,
    marginCurrencyShortName: "INR",
  });
  results.push({ layer: 2, type: "LIMIT", price: refPrice, qty: layer2Qty, response: l2Res });

  const positionId = await waitForPositionId(config.coindcx.symbol);
  if (!positionId) {
    return {
      ok: false,
      status: "ENTRY_PENDING",
      reason: "POSITION_NOT_YET_CONFIRMED_FOR_TPSL",
      orders: results,
      tpsl: { stopLoss: adjustedSl, takeProfit: adjustedTp, verified: false },
    };
  }

  const validTp =
    (side === "sell" && adjustedTp < refPrice) || (side === "buy" && adjustedTp > refPrice)
      ? adjustedTp
      : undefined;

  const tpslRes = await setPositionTpsl({
    positionId,
    stopLossPrice: adjustedSl,
    ...(validTp !== undefined ? { takeProfitPrice: validTp } : {}),
  });

  return {
    ok: true,
    status: validTp !== undefined ? "SL_TP_VERIFIED" : "SL_ONLY_TP_SKIPPED",
    reason: validTp !== undefined ? null : "TP_SIDE_MISMATCH_SKIPPED",
    orders: results,
    tpsl: { stopLoss: adjustedSl, takeProfit: validTp ?? null, verified: true, response: tpslRes },
  };
}
