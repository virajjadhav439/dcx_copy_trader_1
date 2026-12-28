import crypto from "crypto";
import axios from "axios";
import { config } from "../../config/env.js";

function signPayload(bodyObj) {
  const payload = JSON.stringify(bodyObj);
  const signature = crypto
    .createHmac("sha256", config.coindcx.apiSecret)
    .update(payload)
    .digest("hex");
  return { payload, signature };
}

async function signedPost(endpoint, bodyObj) {
  const body = { ...bodyObj, timestamp: Date.now() };
  const { payload, signature } = signPayload(body);
  const { data } = await axios.post(`${config.coindcx.baseUrl}${endpoint}`, payload, {
    headers: {
      "Content-Type": "application/json",
      "X-AUTH-APIKEY": config.coindcx.apiKey,
      "X-AUTH-SIGNATURE": signature,
    },
    timeout: 10000,
  });
  return data;
}

export async function fetchActivePositions() {
  return signedPost("/exchange/v1/derivatives/futures/positions", {
    margin_currency_short_name: ["INR"],
  });
}

export async function createFuturesOrder({
  side,
  orderType,
  price,
  totalQuantity,
  leverage,
  marginCurrencyShortName = "INR",
  notification = process.env.COINDCX_ORDER_NOTIFICATION || "email_notification",
}) {
  if (!config.tradingEnabled) {
    return { skipped: true, reason: "TRADING_ENABLED_FALSE" };
  }
  return signedPost("/exchange/v1/derivatives/futures/orders/create", {
    order: {
      side, // "buy" | "sell"
      pair: config.coindcx.symbol, // e.g. "B-XAU_USDT"
      order_type: orderType, // "market_order" | "limit_order"
      price: orderType === "limit_order" ? String(price) : undefined,
      total_quantity: Number(totalQuantity),
      leverage: Number(leverage),
      margin_currency_short_name: marginCurrencyShortName,
      notification,
      time_in_force: orderType === "limit_order" ? "good_till_cancel" : undefined,
    },
  });
}

export async function setPositionTpsl({ positionId, stopLossPrice, takeProfitPrice }) {
  if (!config.tradingEnabled) {
    return { skipped: true, reason: "TRADING_ENABLED_FALSE" };
  }
  const sl = Number(stopLossPrice);
  const tp = Number(takeProfitPrice);
  if (!positionId || !Number.isFinite(sl) || sl <= 0 || !Number.isFinite(tp) || tp <= 0) {
    return { ok: false, reason: "INVALID_TPSL_PRICES", stopLossPrice: sl, takeProfitPrice: tp };
  }
  return signedPost("/exchange/v1/derivatives/futures/positions/create_tpsl", {
    id: positionId,
    take_profit: {
      stop_price: String(tp),
      order_type: "take_profit_market",
    },
    stop_loss: {
      stop_price: String(sl),
      order_type: "stop_market",
    },
  });
}

export async function hasOpenPosition(pair) {
  const raw = await fetchActivePositions();
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(raw?.positions)
      ? raw.positions
      : Array.isArray(raw?.data)
        ? raw.data
        : [];

  const norm = (v) => String(v || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const target = norm(pair);

  const active = list.filter((p) => {
    const posPair = norm(p?.pair || p?.symbol || p?.market);
    const qty = Number(p?.active_pos ?? p?.size ?? 0);
    return (!target || posPair.includes(target) || target.includes(posPair)) && Math.abs(qty) > 0;
  });

  return { open: active.length > 0, positions: active };
}

export async function closePositionMarket({ pair = config.coindcx.symbol, fraction = 1 } = {}) {
  if (!config.tradingEnabled) {
    return { skipped: true, reason: "TRADING_ENABLED_FALSE", fraction };
  }
  const { open, positions } = await hasOpenPosition(pair);
  if (!open || !positions.length) {
    return { ok: false, reason: "NO_OPEN_POSITION" };
  }
  const pos = positions[0];
  const activeQty = Number(pos.active_pos || 0);
  const absQty = Math.abs(activeQty);
  const closeSide = activeQty > 0 ? "sell" : "buy";
  const rawQty = absQty * Math.min(Math.max(Number(fraction), 0.1), 1);
  const closeQty =
    fraction >= 1
      ? Number(absQty.toFixed(3))
      : Number((Math.floor(rawQty * 1000) / 1000).toFixed(3));

  if (closeQty < 0.002) {
    return { ok: false, reason: `CLOSE_QTY_BELOW_MIN (${closeQty})` };
  }

  return signedPost("/exchange/v1/derivatives/futures/orders/create", {
    order: {
      side: closeSide,
      pair,
      order_type: "market_order",
      total_quantity: closeQty,
      leverage: Number(pos.leverage || config.risk.leverage),
      margin_currency_short_name: pos.margin_currency_short_name || "INR",
      notification: process.env.COINDCX_ORDER_NOTIFICATION || "email_notification",
    },
  });
}

export async function updateOpenPositionTpsl({ pair = config.coindcx.symbol, stopLossPrice, takeProfitPrice }) {
  if (!config.tradingEnabled) {
    return { skipped: true, reason: "TRADING_ENABLED_FALSE" };
  }
  const { open, positions } = await hasOpenPosition(pair);
  if (!open || !positions.length) {
    return { ok: false, reason: "NO_OPEN_POSITION" };
  }
  const pos = positions[0];
  const positionId = pos?.id || pos?.position_id;
  if (!positionId) {
    return { ok: false, reason: "MISSING_POSITION_ID" };
  }

  const currentTp = Number(pos?.take_profit_price ?? pos?.tp_price ?? 0);
  const currentSl = Number(pos?.stop_loss_price ?? pos?.sl_price ?? 0);
  const finalTp = takeProfitPrice ?? (currentTp > 0 ? currentTp : undefined);
  const finalSl = stopLossPrice ?? (currentSl > 0 ? currentSl : undefined);

  return setPositionTpsl({
    positionId,
    stopLossPrice: finalSl,
    takeProfitPrice: finalTp,
  });
}
