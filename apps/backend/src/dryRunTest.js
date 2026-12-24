import { config } from "./config/env.js";
import { parseTelegramMessage } from "./services/deepseek/parser.js";
import { computeOffset, validateSignal, buildLayerPlan } from "./engine/executionEngine.js";
import { executeTwoLayerPlan } from "./engine/executor.js";

const samples = [
  {
    label: "SELL_SIGNAL",
    text: "XAUUSD SELL NOW 3658/3662\nTp1 3655\nTp2 3650\nTp3 3645\nTp4 3640\nTp5 3635\nSL.TP 3670.00",
  },
  {
    label: "BUY_SIGNAL",
    text: "XAUUSD BUY NOW 3660/3656\nTp1 3665\nTp2 3670\nTp3 3675\nTp4 3680\nTp5 3685\nSL.TP 3650.00",
  },
  {
    label: "TP_HIT",
    text: "(#XAUUSD_SELL\nTP/1 HIT\n50 PIP'S MARKET MOVED",
  },
  {
    label: "PROMO",
    text: "Are you Big Loss? Recover your Big Loss @Forex_King265",
  },
];

const mockState = { killSwitch: false };
const offset = computeOffset(3636.99, 3641.36, config.risk.offsetMode, config.risk.staticOffset);

for (const s of samples) {
  const parsed = await parseTelegramMessage(s.text);
  console.log(`\n=== ${s.label} ===`);
  console.log("Parsed:", JSON.stringify(parsed));

  if (parsed?.message_type !== "NEW_SIGNAL") {
    console.log("Decision: IGNORED");
    continue;
  }

  const check = validateSignal(parsed, config);
  if (!check.ok) {
    console.log("Decision: REJECTED ->", check.reason);
    continue;
  }

  const adjEntry = {
    min: Number((parsed.entry.min + offset).toFixed(2)),
    max: Number((parsed.entry.max + offset).toFixed(2)),
  };
  const plan = buildLayerPlan(config.risk.fallbackCapital, config.risk, parsed.direction, adjEntry, offset);
  const doc = {
    layerPlan: plan,
    selectedTp: Number((check.selectedTp + offset).toFixed(2)),
  };
  const exec = await executeTwoLayerPlan({ doc, parsed, offset, runtimeState: mockState });
  console.log("Offset:", offset, "| Selected TP:", doc.selectedTp);
  console.log("Plan:", JSON.stringify(plan));
  console.log("Dry-run exec:", JSON.stringify(exec));
}
