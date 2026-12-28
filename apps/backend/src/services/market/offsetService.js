import axios from "axios";
import { config } from "../../config/env.js";
import { computeOffset } from "../../engine/executionEngine.js";

let cachedSpot = { price: null, source: "fallback_static", fetchedAt: 0 };
const SPOT_TTL_MS = 15000;

let dailyAnchor = { dayKey: null, offset: null, rawOffset: null, setAt: null };

// Band around today's anchor (default: 4.5 -> [3.5, 5.5] when ±1.0)
const OFFSET_LOWER_BAND_USD = Number(process.env.OFFSET_LOWER_BAND_USD ?? 1.0);
const OFFSET_UPPER_BAND_USD = Number(process.env.OFFSET_UPPER_BAND_USD ?? 1.0);
// "upper" biases toward upper bound inside the band; "anchor" pins dailyAnchor; "clamped" keeps live inside band
const OFFSET_BAND_MODE = String(process.env.OFFSET_BAND_MODE || "upper").toLowerCase();
const OFFSET_UPPER_PAD_USD = Number(process.env.OFFSET_UPPER_PAD_USD ?? 0.5);
const MANUAL_DAILY_OFFSET =
  process.env.DAILY_OFFSET_OVERRIDE !== undefined && process.env.DAILY_OFFSET_OVERRIDE !== ""
    ? Number(process.env.DAILY_OFFSET_OVERRIDE)
    : null;

function getIstDayKey(date = new Date()) {
  const ist = new Date(date.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
}

function clamp(val, min, max) {
  return Math.min(max, Math.max(min, val));
}

function extractPrices(side) {
  if (!side) return [];
  if (Array.isArray(side)) {
    return side
      .map((row) => (Array.isArray(row) ? Number(row[0]) : Number(row?.price)))
      .filter((n) => Number.isFinite(n) && n > 0);
  }
  return Object.keys(side)
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0);
}

export async function fetchCoinDCXGoldPrice() {
  const pair = config.coindcx.symbol || "B-XAU_USDT";
  try {
    const { data } = await axios.get(
      `https://public.coindcx.com/market_data/v3/orderbook/${pair}-futures/10`,
      { timeout: 3000 }
    );
    const asks = extractPrices(data?.asks);
    const bids = extractPrices(data?.bids);
    if (asks.length && bids.length) {
      const mid = (Math.min(...asks) + Math.max(...bids)) / 2;
      if (Number.isFinite(mid) && mid > 0) {
        return { price: Number(mid.toFixed(2)), source: "coindcx_orderbook_mid" };
      }
    }
  } catch {
    // fallback below
  }

  const { data } = await axios.get("https://api.coindcx.com/exchange/ticker", { timeout: 4000 });
  const match = Array.isArray(data)
    ? data.find((t) => t.market === "XAUUSDT" || t.market === pair)
    : null;
  const price = Number(match?.last_price || 0);
  return { price: Number.isFinite(price) && price > 0 ? price : 0, source: "coindcx_ticker" };
}

export async function fetchSpotGoldPrice(force = false) {
  if (!force && cachedSpot.price && Date.now() - cachedSpot.fetchedAt < SPOT_TTL_MS) {
    return cachedSpot;
  }

  try {
    const { data } = await axios.get("https://api.gold-api.com/price/XAU", { timeout: 5000 });
    const spot = Number(data?.price);
    if (Number.isFinite(spot) && spot > 0) {
      cachedSpot = { price: Number(spot.toFixed(2)), source: "gold_api_xauusd", fetchedAt: Date.now() };
      return cachedSpot;
    }
  } catch {
    // fallback below
  }

  try {
    const { data } = await axios.get("https://data-asg.goldprice.org/dbXRates/USD", {
      timeout: 5000,
      headers: { "User-Agent": "Mozilla/5.0" },
    });
    const spot = Number(data?.items?.[0]?.xauPrice);
    if (Number.isFinite(spot) && spot > 0) {
      cachedSpot = { price: Number(spot.toFixed(2)), source: "goldprice_org_xauusd", fetchedAt: Date.now() };
      return cachedSpot;
    }
  } catch {
    // keep cached spot if available
  }

  return cachedSpot.price ? cachedSpot : { price: null, source: "fallback_static", fetchedAt: Date.now() };
}

export async function getMarketOffset() {
  const [dcx, spot] = await Promise.all([fetchCoinDCXGoldPrice(), fetchSpotGoldPrice()]);
  const hasLivePair = Boolean(spot.price && dcx.price);
  const rawOffset = hasLivePair
    ? computeOffset(spot.price, dcx.price, config.risk.offsetMode, config.risk.staticOffset)
    : computeOffset(0, 0, "static", config.risk.staticOffset);

  const dayKey = getIstDayKey();
  let effectiveOffset = rawOffset;

  if (config.risk.offsetMode !== "static" && (hasLivePair || Number.isFinite(MANUAL_DAILY_OFFSET))) {
    if (dailyAnchor.dayKey !== dayKey || dailyAnchor.offset === null) {
      const anchorSeed = Number.isFinite(MANUAL_DAILY_OFFSET) ? MANUAL_DAILY_OFFSET : rawOffset;
      dailyAnchor = {
        dayKey,
        offset: Number(anchorSeed.toFixed(2)),
        rawOffset,
        setAt: new Date().toISOString(),
      };
    }

    const minAllowed = dailyAnchor.offset - OFFSET_LOWER_BAND_USD;
    const maxAllowed = dailyAnchor.offset + OFFSET_UPPER_BAND_USD;
    const clampedLive = clamp(rawOffset, minAllowed, maxAllowed);

    if (OFFSET_BAND_MODE === "anchor") {
      effectiveOffset = dailyAnchor.offset;
    } else if (OFFSET_BAND_MODE === "upper") {
      effectiveOffset = clamp(
        Math.max(clampedLive, dailyAnchor.offset + OFFSET_UPPER_PAD_USD),
        minAllowed,
        maxAllowed
      );
    } else {
      effectiveOffset = clampedLive;
    }
    effectiveOffset = Number(effectiveOffset.toFixed(2));
  }

  return {
    symbol: config.coindcx.symbol,
    coindcxPrice: dcx.price,
    coindcxSource: dcx.source,
    spotPrice: spot.price,
    spotSource: spot.source,
    offset: effectiveOffset,
    rawOffset,
    dailyAnchorOffset: dailyAnchor.offset,
    band: {
      mode: OFFSET_BAND_MODE,
      min: Number(((dailyAnchor.offset ?? effectiveOffset) - OFFSET_LOWER_BAND_USD).toFixed(2)),
      max: Number(((dailyAnchor.offset ?? effectiveOffset) + OFFSET_UPPER_BAND_USD).toFixed(2)),
    },
    dailyAnchorDay: dailyAnchor.dayKey,
    mode: hasLivePair ? `${config.risk.offsetMode}_${OFFSET_BAND_MODE}_band` : "static_fallback",
    updatedAt: new Date().toISOString(),
  };
}