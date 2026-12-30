export function evaluateRiskGate({
  parsed,
  entryAnchor,
  capital,
  riskConfig,
  recentSignals = [],
  nowMs = Date.now(),
}) {
  const sl = Number(parsed?.stop_loss);
  const anchor = Number(entryAnchor);
  const maxDailyLoss = Number(riskConfig?.maxDailyLoss ?? 200);
  const leverage = Number(riskConfig?.leverage ?? 90);
  const marginPct = Number(riskConfig?.isolatedMarginPercent ?? 10);

  if (!Number.isFinite(sl) || !Number.isFinite(anchor) || anchor <= 0) {
    return { ok: false, reason: "RISK_GATE_INVALID_SL_OR_ENTRY" };
  }

  const dir = String(parsed?.direction || "").toUpperCase();
  if (dir === "BUY" && sl >= anchor) {
    return { ok: false, reason: "RISK_GATE_BUY_SL_ABOVE_ENTRY" };
  }
  if (dir === "SELL" && sl <= anchor) {
    return { ok: false, reason: "RISK_GATE_SELL_SL_BELOW_ENTRY" };
  }

  const sixHoursAgo = nowMs - 6 * 60 * 60 * 1000;
  const recentOutcomes = recentSignals
    .filter((s) => {
      const ts = new Date(s?.createdAt || s?.messageDate || 0).getTime();
      return ts >= sixHoursAgo && (s?.messageType === "SL_HIT" || s?.messageType === "TP_HIT");
    })
    .slice(0, 2);

  if (recentOutcomes.length === 2 && recentOutcomes.every((s) => s.messageType === "SL_HIT")) {
    return { ok: false, reason: "RISK_GATE_CONSECUTIVE_SL_BREAKER", tripKillSwitch: true };
  }

  const lastSl = recentSignals.find((s) => s?.messageType === "SL_HIT");
  if (lastSl) {
    const slTs = new Date(lastSl?.createdAt || lastSl?.messageDate || 0).getTime();
    const diffMin = (nowMs - slTs) / 60000;
    if (diffMin >= 0 && diffMin < 30) {
      return { ok: false, reason: `RISK_GATE_POST_SL_COOLDOWN_${Math.ceil(30 - diffMin)}m` };
    }
  }

  const allocatedMargin = (Number(capital) * marginPct) / 100;
  const slMovePct = Math.abs(anchor - sl) / anchor;
  const estLossAtSl = allocatedMargin * leverage * slMovePct;
  const cappedLoss = Math.min(allocatedMargin, estLossAtSl);

  if (cappedLoss > maxDailyLoss) {
    return { ok: false, reason: `RISK_GATE_SL_LOSS_EXCEEDS_CAP_${cappedLoss.toFixed(0)}` };
  }

  return {
    ok: true,
    reason: null,
    metrics: {
      allocatedMargin: Number(allocatedMargin.toFixed(2)),
      slDistance: Number(Math.abs(anchor - sl).toFixed(2)),
      estLossAtSl: Number(cappedLoss.toFixed(2)),
    },
  };
}
