import axios from "axios";
import { config } from "../../config/env.js";

const SYSTEM_PROMPT = `You classify Telegram XAUUSD gold signals into strict JSON.
Allowed message_type: NEW_SIGNAL, ENTRY_UPDATE, TP_UPDATE, SL_UPDATE, TP_HIT, SL_HIT, IMMEDIATE_CLOSE, FULL_CLOSE, CANCEL_SIGNAL, COMMENTARY, PROMOTION, UNKNOWN.
Never guess missing or malformed prices. Return JSON only:
{"message_type":"...","symbol":"XAUUSD","direction":"BUY|SELL|null","entry":{"min":null,"max":null},"take_profits":[],"stop_loss":null,"confidence":0}`;

export async function parseTelegramMessage(text) {
  const { data } = await axios.post(
    "https://api.deepseek.com/chat/completions",
    {
      model: config.deepseek.model,
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: text },
      ],
    },
    {
      headers: { Authorization: `Bearer ${config.deepseek.apiKey}`, "Content-Type": "application/json" },
      timeout: 15000,
    }
  );
  return JSON.parse(data.choices[0].message.content);
}
