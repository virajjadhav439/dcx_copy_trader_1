# DCX Copy Trader 1

Automated Telegram-to-CoinDCX Futures (`B-XAU_USDT`, INR-margin) monitor and execution engine with a React + Socket.IO dashboard.

## Setup
1. Copy `.env.example` to `.env` and fill in your credentials (never commit `.env` or Telegram `.session` files).
2. Install dependencies in `apps/backend` and `apps/frontend`, then run `npm run build` in `apps/frontend`.
3. Start the backend (`TRADING_ENABLED=false` for dry-run).

## Safety Notes
- High-leverage derivatives trading carries liquidation and slippage risk.
- Keep `TRADING_ENABLED=false` until you have verified sizing, `N - 2` TP selection, and close handlers.
