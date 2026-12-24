import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../../../.env") });

const num = (v, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

export const config = {
  env: process.env.NODE_ENV || "development",
  port: num(process.env.PORT, 4000),
  timezone: process.env.TIMEZONE || "Asia/Kolkata",
  mongoUri: process.env.MONGODB_URI,
  telegram: {
    apiId: num(process.env.TELEGRAM_API_ID, 0),
    apiHash: process.env.TELEGRAM_API_HASH || "",
    session: process.env.TELEGRAM_SESSION || "",
    groupId: process.env.TELEGRAM_GROUP_ID || "",
    adminIds: (process.env.TELEGRAM_TRUSTED_ADMIN_IDS || "").split(",").map(s => s.trim()).filter(Boolean),
  },
  deepseek: {
    apiKey: process.env.DEEPSEEK_API_KEY || "",
    model: process.env.DEEPSEEK_MODEL || "deepseek-flash",
  },
  coindcx: {
    apiKey: process.env.COINDCX_API_KEY || "",
    apiSecret: process.env.COINDCX_API_SECRET || "",
    symbol: process.env.COINDCX_SYMBOL || "B-XAU_USDT",
    baseUrl: process.env.COINDCX_BASE_URL || "https://api.coindcx.com",
  },
  risk: {
    fallbackCapital: num(process.env.ACCOUNT_CAPITAL, 910),
    isolatedMarginPercent: num(process.env.ISOLATED_MARGIN_PERCENT, 2),
    leverage: num(process.env.LEVERAGE, 90),
    maxPositions: num(process.env.MAX_POSITION_LIMIT, 1),
    maxDailyLoss: num(process.env.MAX_DAILY_LOSS, 0),
    maxSlippage: num(process.env.MAX_SLIPPAGE, 0),
    firstLayerPercent: num(process.env.FIRST_LAYER_PERCENT, 50),
    secondLayerPercent: num(process.env.SECOND_LAYER_PERCENT, 50),
    targetOffsetFromEnd: num(process.env.TARGET_OFFSET_FROM_END, 2),
    expiryMinutes: num(process.env.SIGNAL_EXPIRY_MINUTES, 15),
    offsetMode: process.env.OFFSET_MODE || "dynamic",
    staticOffset: num(process.env.STATIC_PRICE_OFFSET, 0),
  },
  tradingEnabled: process.env.TRADING_ENABLED === "true",
};
