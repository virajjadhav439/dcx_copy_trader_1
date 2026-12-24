import { config } from "../config/env.js";
import { hasOpenPosition, createFuturesOrder, setPositionTpsl } from "../services/coindcx/orders.js";

// Real CoinDCX UI/execution constraints for B-XAU_USDT (Isolated, 90x, INR margin)
const PRICE_INC = 0.01;
const QTY_INC = 0.001;
const MIN_ORDER_QTY = 0.002; // UI rejects <= 0.002 XAU ("should be more than 0.002 XAU")
const MIN_LAYER_MARGIN_INR = 9; // ~0.002 XAU at 90x leverage

function roundToStep(value, step, mode = "floor") {
  const factor = Math.round(1 / step);
  const scaled = value * factor;
  const rounded =
    mode === "round" ? Math.round(scaled) : mode === "ceil" ? Math.ceil(scaled) : Math.floor(scaled);
  return Number((rounded / factor).toFixed(step.toString().split(".")[1]?.length || 0));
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

  const refPrice = roundToStep(Number(plan.layer2?.price || parsed.entry.min + offset), PRICE_INC, "round");
  const leverage = config.risk.leverage;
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

  // Layer 1: Market order (50% of isolated margin)
  const l1Res = await createFuturesOrder({
    side,
    orderType: "market_order",
    totalQuantity: layer1Qty,
    leverage,
  });
  results.push({ layer: 1, type: "MARKET", qty: layer1Qty, response: l1Res });

  // Layer 2: Limit order (50% of isolated margin)
  const l2Res = await createFuturesOrder({
    side,
    orderType: "limit_order",
    price: refPrice,
    totalQuantity: layer2Qty,
    leverage,
  });
  results.push({ layer: 2, type: "LIMIT", price: refPrice, qty: layer2Qty, response: l2Res });

  if (!config.tradingEnabled) {
    return {
      ok: true,
      status: "VALIDATED",
      reason: "TRADING_DISABLED_DRY_RUN",
      orders: results,
      tpsl: { stopLoss: adjustedSl, takeProfit: adjustedTp, verified: false },
    };
  }

  // CoinDCX requires an active position before calling create_tpsl
  const afterPos = await hasOpenPosition(config.coindcx.symbol);
  const positionId = afterPos.positions?.[0]?.id;
  if (!positionId) {
    return {
      ok: false,
      status: "ENTRY_PENDING",
      reason: "POSITION_NOT_YET_CONFIRMED_FOR_TPSL",
      orders: results,
      tpsl: { stopLoss: adjustedSl, takeProfit: adjustedTp, verified: false },
    };
  }

  const tpslRes = await setPositionTpsl({
    positionId,
    stopLossPrice: adjustedSl,
    takeProfitPrice: adjustedTp,
  });

  return {
    ok: true,
    status: "SL_TP_VERIFIED",
    reason: null,
    orders: results,
    tpsl: { stopLoss: adjustedSl, takeProfit: adjustedTp, verified: true, response: tpslRes },
  };
}


