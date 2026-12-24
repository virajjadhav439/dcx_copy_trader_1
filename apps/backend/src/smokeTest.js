import { connectMongo } from "./config/db.js";
import { fetchFuturesWallets } from "./services/coindcx/client.js";
import { config } from "./config/env.js";

async function smokeTest() {
  const conn = await connectMongo();
  console.log("MongoDB Atlas connected:", conn.host);
  const wallets = await fetchFuturesWallets();
  console.log("CoinDCX wallets count:", Array.isArray(wallets) ? wallets.length : typeof wallets);
  console.log("TRADING_ENABLED:", config.tradingEnabled);
  process.exit(0);
}

smokeTest().catch((err) => {
  console.error("Smoke test failed:", err.response?.data || err.message);
  process.exit(1);
});
