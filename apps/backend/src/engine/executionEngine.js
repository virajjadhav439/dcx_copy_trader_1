export function computeOffset(spotPrice, coindcxPrice, mode = "dynamic", staticOffset = 0) {
  if (mode === "static") return staticOffset;
  return Number((coindcxPrice - spotPrice).toFixed(2));
}

export function selectTargetTP(tps = [], offsetFromEnd = 3) {
  if (!Array.isArray(tps) || tps.length < 3) return { ok: false, reason: "INSUFFICIENT_TPS" };
  const idx = tps.length - offsetFromEnd;
  if (idx < 0 || idx >= tps.length) return { ok: false, reason: "INVALID_TP_OFFSET" };
  return { ok: true, tp: tps[idx], index: idx };
}

export function validateSignal(parsed, config) {
  if (!parsed || parsed.message_type !== "NEW_SIGNAL") return { ok: false, reason: "NOT_NEW_SIGNAL" };
  const { direction, entry, take_profits: tps, stop_loss: sl } = parsed;
  if (!["BUY", "SELL"].includes(direction)) return { ok: false, reason: "BAD_DIRECTION" };
  if (!entry || typeof entry.min !== "number" || typeof entry.max !== "number" || entry.min > entry.max) {
    return { ok: false, reason: "MALFORMED_ENTRY" };
  }
  if (typeof sl !== "number") return { ok: false, reason: "MISSING_SL" };
  const tpCheck = selectTargetTP(tps, config.risk.targetOffsetFromEnd);
  if (!tpCheck.ok) return tpCheck;

  if (direction === "BUY" && (sl >= entry.min || tpCheck.tp <= entry.min)) {
    return { ok: false, reason: "BUY_DIRECTION_CONTRADICTION" };
  }
  if (direction === "SELL" && (sl <= entry.max || tpCheck.tp >= entry.max)) {
    return { ok: false, reason: "SELL_DIRECTION_CONTRADICTION" };
  }
  return { ok: true, selectedTp: tpCheck.tp };
}

export function buildLayerPlan(capital, risk, direction, adjustedEntry, _offset = 0) {
  const totalMargin = capital * (risk.isolatedMarginPercent / 100);
  const layer1Margin = totalMargin * (risk.firstLayerPercent / 100);
  const layer2Margin = totalMargin * (risk.secondLayerPercent / 100);
  const layer2Price =
    direction === "SELL"
      ? Number(adjustedEntry.min.toFixed(2))
      : Number(adjustedEntry.max.toFixed(2));

  return {
    totalMargin,
    layer1: { type: "MARKET", margin: layer1Margin },
    layer2: { type: "LIMIT", margin: layer2Margin, price: layer2Price },
  };
}
