export function computeOffset() {
  return 0;
}

export function selectTargetTP(tps = [], offsetFromEnd = 3) {
  if (!Array.isArray(tps) || tps.length < 3) return { ok: false, reason: "INSUFFICIENT_TPS" };
  const idx = tps.length - offsetFromEnd;
  if (idx < 0 || idx >= tps.length) return { ok: false, reason: "INVALID_TP_OFFSET" };
  return { ok: true, tp: tps[idx], index: idx };
}

export function validateSignal(parsed, config) {
  if (!parsed || parsed.message_type !== "NEW_SIGNAL") return { ok: false, reason: "NOT_NEW_SIGNAL" };
  const direction = parsed.direction;
  if (!["BUY", "SELL"].includes(direction)) return { ok: false, reason: "BAD_DIRECTION" };
  const tpCheck = selectTargetTP(parsed.take_profits, config.risk.targetOffsetFromEnd);
  if (!tpCheck.ok) return tpCheck;
  return { ok: true, selectedTp: tpCheck.tp };
}

export function buildLayerPlan(capital, risk, _direction, _adjustedEntry = null, _offset = 0) {
  const totalMargin = capital * (risk.isolatedMarginPercent / 100);
  return {
    totalMargin,
    layer1: { type: "MARKET", margin: totalMargin },
    layer2: { type: "LIMIT", margin: 0, price: null },
  };
}
