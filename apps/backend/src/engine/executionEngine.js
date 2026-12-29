export function computeOffset(_spotPrice = 0, _dcxPrice = 0, _mode = "static", staticOffset = 6) {
  const n = Number(staticOffset);
  return Number.isFinite(n) ? n : 6;
}

export function selectTargetTP(tps = [], offsetFromEnd = 2) {
  if (!Array.isArray(tps) || tps.length < 4) return { ok: false, reason: "INSUFFICIENT_TPS_FOR_TP4" };
  const idx = tps.length - Number(offsetFromEnd || 2);
  if (idx < 0 || idx >= tps.length) return { ok: false, reason: "INVALID_TP_OFFSET" };
  return { ok: true, tp: tps[idx], index: idx };
}

export function validateSignal(parsed, config) {
  if (!parsed || parsed.message_type !== "NEW_SIGNAL") return { ok: false, reason: "NOT_NEW_SIGNAL" };
  const direction = parsed.direction;
  if (!["BUY", "SELL"].includes(direction)) return { ok: false, reason: "BAD_DIRECTION" };
  const offsetFromEnd = config?.risk?.targetOffsetFromEnd ?? 2;
  const tpCheck = selectTargetTP(parsed.take_profits, offsetFromEnd);
  if (!tpCheck.ok) return tpCheck;
  return { ok: true, selectedTp: tpCheck.tp, tpIndex: tpCheck.index };
}

export function buildLayerPlan(capital, risk, direction, adjustedEntry = null, offset = 6) {
  const marginPct = Number(risk?.isolatedMarginPercent ?? 10);
  const l1Pct = Number(risk?.firstLayerPercent ?? 70) / 100;
  const l2Pct = Number(risk?.secondLayerPercent ?? 30) / 100;
  const totalMargin = Number((capital * (marginPct / 100)).toFixed(2));
  const l1Margin = Number((totalMargin * l1Pct).toFixed(2));
  const l2Margin = Number((totalMargin - l1Margin).toFixed(2));

  const minE = adjustedEntry?.min;
  const maxE = adjustedEntry?.max;
  const anchorEntry =
    direction === "SELL"
      ? (Number.isFinite(minE) ? minE : maxE)
      : (Number.isFinite(maxE) ? maxE : minE);

  const l2Price = Number.isFinite(anchorEntry) ? Number(anchorEntry.toFixed(2)) : null;

  return {
    totalMargin,
    offsetApplied: computeOffset(0, 0, "static", offset),
    layer1: { type: "MARKET", margin: l1Margin },
    layer2: { type: "LIMIT", margin: l2Margin, price: l2Price },
  };
}

