# DCX Copy Trader 1 — Agent Rules
- Runtime: Node.js + Express + Socket.IO (JavaScript only; no TS/Python without approval).
- Frontend: React + Vite + Tailwind + shadcn/ui (light/off-white theme; built and served by backend).
- Database: MongoDB Atlas (do NOT install MongoDB Compass or local MongoDB).
- AI: DeepSeek API (deepseek-flash / V4.1-Flash) for classification & JSON extraction only; never executes trades.
- Exchange: CoinDCX (HMAC-SHA256, IP-bound key, no withdrawals, read-only check before orders; never log secrets).
- Safety: Idempotency by Telegram msg ID, reject malformed/ambiguous/contradictory signals, preserve reply chains & timestamps (delayed TP_HIT != close), verify SL/TP on exchange, default TP index = total - 2, kill switch & TRADING_ENABLED guard.
