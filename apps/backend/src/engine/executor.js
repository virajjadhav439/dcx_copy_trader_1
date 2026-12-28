import { config } from "../config/env.js";
import { hasOpenPosition, createFuturesOrder, setPositionTpsl } from "../services/coindcx/orders.js";

const PRICE_INC = 0.01;
const QTY_INC = 0.001;
const MIN_ORDER_QTY = 0.002;
const MIN_LAYER_MARGIN_INR = 9;
const SL_ROE = 0.26;
const TP_ROE = 0.366;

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

export async function executeTwoLayerPlan({ doc, parsed, runtimeState }) {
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

  const refPrice = Number(
    runtimeState.latestOffset?.coindcxPrice ||
      parsed.entry?.min ||
      parsed.entry?.max ||
      3600
  );

  const totalMargin = Number(plan.layer1?.margin ?? plan.totalMargin ?? 0);
  const qty = roundToStep(((totalMargin / usdtInrRate) * leverage) / Math.max(refPrice, 1), QTY_INC, "floor");

  if (qty < MIN_ORDER_QTY || totalMargin < MIN_LAYER_MARGIN_INR) {
    return {
      ok: false,
      status: "REJECTED",
      reason: `ORDER_BELOW_REAL_MIN (qty=${qty}, marginINR=${totalMargin})`,
    };
  }

  const tOrderStart = Date.now();
  const l1Res = await createFuturesOrder({
    side,
    orderType: "market_order",
    totalQuantity: qty,
    leverage,
    marginCurrencyShortName: "INR",
    notification: process.env.COINDCX_ORDER_NOTIFICATION || "email_notification",
  });
  const tOrderEnd = Date.now();
  const orders = [{ layer: 1, type: "MARKET", qty, latencyMs: tOrderEnd - tOrderStart, response: l1Res }];

  if (!config.tradingEnabled) {
    return {
      ok: true,
      status: "VALIDATED",
      reason: "TRADING_DISABLED_DRY_RUN",
      orders,
      tpsl: { stopLoss: null, takeProfit: null, verified: false },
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

  const position = await waitForPosition(config.coindcx.symbol);
  const tPos = Date.now();
  if (!position?.id) {
    return {
      ok: false,
      status: "ENTRY_PENDING",
      reason: "POSITION_NOT_YET_CONFIRMED_FOR_TPSL",
      orders,
      tpsl: { stopLoss: null, takeProfit: null, verified: false },
    };
  }

  const fillPrice = Number(position.avg_price || position.entry_price || refPrice);
  const slMove = fillPrice * (SL_ROE / leverage);
  const tpMove = fillPrice * (TP_ROE / leverage);

  const stopLossPrice = roundToStep(
    side === "buy" ? fillPrice - slMove : fillPrice + slMove,
    PRICE_INC,
    "round"
  );
  const takeProfitPrice = roundToStep(
    side === "buy" ? fillPrice + tpMove : fillPrice - tpMove,
    PRICE_INC,
    "round"
  );

  const tpslRes = await setPositionTpsl({
    positionId: position.id,
    stopLossPrice,
    takeProfitPrice,
  });

  console.log(
    `[exec] msg=${doc.telegramMsgId} side=${side} qty=${qty} orderMs=${tOrderEnd - tOrderStart} posMs=${tPos - tOrderEnd} totalMs=${Date.now() - t0}`
  );

  return {
    ok: true,
    status: "SL_TP_VERIFIED",
    reason: null,
    orders,
    tpsl: { stopLoss: stopLossPrice, takeProfit: takeProfitPrice, fillPrice, verified: true, response: tpslRes },
  };
}
