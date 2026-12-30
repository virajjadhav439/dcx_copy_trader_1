import axios from "axios";
import { config } from "../../config/env.js";

const VALIDATOR_PROMPT = `You are a strict risk-aware XAUUSD futures trade validator.
You receive:
1. A parsed Telegram signal (direction, entry, stop_loss, take_profits)
2. Deterministic risk metrics (SL distance, estimated loss at SL, consecutive SL count)
3. Current market snapshot (latest price, offset, trend/notes if available)

Decide whether to ALLOW or SKIP the trade.
Skip if:
- The entry is severely chased/already far past favorable entry or TP1
- SL is invalid, inverted, or dangerously tight/wide relative to risk metrics
- Market context clearly conflicts with the signal direction

Return strict JSON only, no markdown fences:
{"decision":"ALLOW|SKIP","confidence":0,"reason":"short reason"}`;

function extractDecision(raw) {
  if (typeof raw !== "string") return { decision: "SKIP", confidence: 0, reason: "EMPTY_VALIDATOR_RESPONSE" };
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const parsed = JSON.parse(cleaned);
  const decision = String(parsed?.decision || "SKIP").toUpperCase() === "ALLOW" ? "ALLOW" : "SKIP";
  return {
    decision,
    confidence:
      typeof parsed?.confidence === "number" && Number.isFinite(parsed.confidence)
        ? parsed.confidence
        : 0,
    reason: String(parsed?.reason || (decision === "ALLOW" ? "OK" : "VALIDATOR_SKIP")).slice(0, 160),
  };
}

export async function validateMarketWithDeepSeek({ parsed, marketSnapshot, riskMetrics }) {
  if (!config.deepseek.apiKey) {
    return { decision: "SKIP", confidence: 0, reason: "MISSING_DEEPSEEK_API_KEY" };
  }

  try {
    const { data } = await axios.post(
      "https://api.deepseek.com/chat/completions",
      {
        model: config.deepseek.model,
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: VALIDATOR_PROMPT },
          {
            role: "user",
            content: JSON.stringify({
              signal: parsed,
              riskMetrics,
              marketSnapshot,
            }),
          },
        ],
      },
      {
        headers: {
          Authorization: `Bearer ${config.deepseek.apiKey}`,
          "Content-Type": "application/json",
        },
        timeout: 3000,
      }
    );
    return extractDecision(data?.choices?.[0]?.message?.content);
  } catch (err) {
    return {
      decision: "SKIP",
      confidence: 0,
      reason: `VALIDATOR_ERROR_${err?.code || err?.message || "TIMEOUT"}`.slice(0, 120),
    };
  }
}
