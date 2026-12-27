import axios from "axios";
import { config } from "../../config/env.js";

const SYSTEM_PROMPT = `You classify Telegram XAUUSD gold signals into strict JSON.
Allowed message_type: NEW_SIGNAL, ENTRY_UPDATE, TP_UPDATE, SL_UPDATE, TP_HIT, SL_HIT, IMMEDIATE_CLOSE, FULL_CLOSE, CANCEL_SIGNAL, COMMENTARY, PROMOTION, UNKNOWN.
Rules:
- Never guess missing or malformed prices.
- Use FULL_CLOSE for "close all", "close full", or "close now" exits; IMMEDIATE_CLOSE only for urgent/partial immediate close instructions.
- Return JSON only, no markdown fences:
{"message_type":"...","symbol":"XAUUSD","direction":"BUY|SELL|null","entry":{"min":null,"max":null},"take_profits":[],"stop_loss":null,"confidence":0}`;

function extractJsonObject(raw) {
  if (typeof raw !== "string") throw new Error("EMPTY_DEEPSEEK_CONTENT");
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const parsed = JSON.parse(cleaned);
  const entry = parsed?.entry && typeof parsed.entry === "object" ? parsed.entry : {};
  return {
    message_type: String(parsed?.message_type || "UNKNOWN").toUpperCase(),
    symbol: String(parsed?.symbol || "XAUUSD").toUpperCase(),
    direction: ["BUY", "SELL"].includes(String(parsed?.direction || "").toUpperCase())
      ? String(parsed.direction).toUpperCase()
      : null,
    entry: {
      min: typeof entry.min === "number" && Number.isFinite(entry.min) ? entry.min : null,
      max: typeof entry.max === "number" && Number.isFinite(entry.max) ? entry.max : null,
    },
    take_profits: Array.isArray(parsed?.take_profits)
      ? parsed.take_profits.filter((n) => typeof n === "number" && Number.isFinite(n))
      : [],
    stop_loss:
      typeof parsed?.stop_loss === "number" && Number.isFinite(parsed.stop_loss)
        ? parsed.stop_loss
        : null,
    confidence:
      typeof parsed?.confidence === "number" && Number.isFinite(parsed.confidence)
        ? parsed.confidence
        : 0,
  };
}

export async function parseTelegramMessage(text) {
  const input = String(text || "").trim();
  if (!input) {
    return {
      message_type: "UNKNOWN",
      symbol: "XAUUSD",
      direction: null,
      entry: { min: null, max: null },
      take_profits: [],
      stop_loss: null,
      confidence: 0,
    };
  }

  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { data } = await axios.post(
        "https://api.deepseek.com/chat/completions",
        {
          model: config.deepseek.model,
          temperature: 0,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: SYSTEM_PROMPT },
            { role: "user", content: input },
          ],
        },
        {
          headers: {
            Authorization: `Bearer ${config.deepseek.apiKey}`,
            "Content-Type": "application/json",
          },
          timeout: 15000,
        }
      );
      return extractJsonObject(data?.choices?.[0]?.message?.content);
    } catch (err) {
      lastErr = err;
      const status = err?.response?.status;
      const retryable = !status || status === 429 || status >= 500;
      if (!retryable || attempt === 1) throw err;
      await new Promise((r) => setTimeout(r, 600));
    }
  }
  throw lastErr;
}

