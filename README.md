# DCX-Copy-Trader-1

Automated XAU/USDT (`B-XAU_USDT`) futures copy-trading monitor and execution engine for CoinDCX (INR-M, isolated margin, `90x`), using a Teleproto Telegram listener, DeepSeek signal classification/parsing (every message parsed), MongoDB Atlas persistence, Socket.IO live updates, Windows toast alerts, and a React/Vite dashboard.

## Architecture & Key Files

- `apps/backend/src/server.js` — Express + Socket.IO server, `/api/status`, `/api/signals` (paginated), `/api/offset`, `/api/kill-switch`, `/api/position/close`, `handleIncomingTelegram` pipeline, `[tg]` timing logs (`tgAgeMs`, `parseMs`), `TP_UPDATE` / `SL_UPDATE` handling (using TP4 on 4+ TPs or last TP otherwise, with `config.risk.staticOffset ?? 6`), and Windows toast notifications (`notifyTradePunch`) on `SL_TP_VERIFIED` / `CLOSED_FULL`.
- `apps/backend/src/services/telegram/listener.js` — Teleproto MTProto client, peer resolution, startup catch-up (`CATCHUP_LIMIT = 20`), `NewMessage` and `EditedMessage` handlers, and bounded seen-ID tracker.
- `apps/backend/src/services/deepseek/parser.js` — DeepSeek API signal parser (`NEW_SIGNAL`, `TP_HIT`, `PROMOTION`, `COMMENTARY`, `TP_UPDATE`, `SL_UPDATE`, `CANCEL_SIGNAL`, `CLOSE_FULL`, `FULL_CLOSE`, `IMMEDIATE_CLOSE`). Every incoming message passes through DeepSeek (no regex bypass).
- `apps/backend/src/services/market/offsetService.js` — CoinDCX orderbook mid-price + spot XAU/USD fetcher (kept for reference pricing / dashboard display; live execution uses the configured static offset `+6`).
- `apps/backend/src/engine/executionEngine.js` — Signal validation, `N-2` TP selection (`TP4` on 5-TP signals), `computeOffset()` returning the static offset (`6`), and two-layer `70/30` plan builder (`isolatedMarginPercent ?? 10` fallback).
- `apps/backend/src/engine/executor.js` — Two-layer `70/30` execution (`MARKET` + resting `LIMIT`), tight `waitForPosition` polling (`300ms` × 6), price-based SL/TP computed directly from signal levels `+ static offset` (`+6`, no ROE %), brief 6s L2 fill-watch TP/SL re-sync, and `[exec]` stage latency logs (`orderMs`, `posMs`, `totalMs`).
- `apps/backend/src/services/coindcx/orders.js` — CoinDCX futures order placement, market close, TP/SL creation/updates, and `notification` field support (`email_notification` default via `COINDCX_ORDER_NOTIFICATION`).
- `apps/backend/src/config/env.js` — Loads `.env` parameters including `ISOLATED_MARGIN_PERCENT`, `LEVERAGE`, `FIRST_LAYER_PERCENT`, `SECOND_LAYER_PERCENT`, `TARGET_OFFSET_FROM_END`, `OFFSET_MODE`, and `STATIC_PRICE_OFFSET`.
- `apps/frontend/src/App.jsx` — Dashboard UI with Kill Switch, 50%/Full close controls, live balance/heartbeat cards, and paginated signals table.

## What Changed in v1.2 (Phase 2)

### 1. Returned to Two-Layer Execution (70/30 Split, 10% Margin)
- Restored two-layer execution in `executionEngine.js` and `executor.js`:
  - **Layer 1 (`MARKET`):** `70%` of allocated margin
  - **Layer 2 (`LIMIT`):** `30%` of allocated margin placed at the favorable entry anchor `+ 6` (`SELL` -> `entry.min + 6`, `BUY` -> `entry.max + 6`)
- Set `.env` and `buildLayerPlan` fallback to `10%` isolated margin (replacing the earlier `24.6%` fallback) for Phase 2 testing, pulling live CoinDCX INR futures balance dynamically on every signal.

### 2. Static `+6` Offset & Price-Based SL/TP (No Percentages)
- Replaced v1.1 ROE-percentage SL/TP with direct price-based placement using `OFFSET_MODE=static` and `STATIC_PRICE_OFFSET=6`.
- `stopLossPrice = rawSl + 6` (`stop_market`) and `takeProfitPrice = rawTp4 + 6` (`take_profit_market`), verified live on CoinDCX (`SL_TP_VERIFIED`).

### 3. TP4 Targeting (`NEW_SIGNAL` & `TP_UPDATE`)
- Standardized on `TARGET_OFFSET_FROM_END=2` (`TP4` on 5-TP signals) in `executionEngine.js` and `executor.js`.
- Patched `TP_UPDATE` in `server.js` to read `config.risk.staticOffset ?? 6` and pick `tps[tps.length - 2]` when 4+ TPs are present (falling back to the last TP otherwise).

### 4. Notifications & Latency Diagnostics (Carried Over from v1.1)
- `notification` parameter in `orders.js` (`COINDCX_ORDER_NOTIFICATION`, defaulting to `email_notification`).
- `notifyTradePunch()` Windows toast alerts in `server.js` on `SL_TP_VERIFIED` / `CLOSED_FULL`.
- Tightened `waitForPosition()` polling (`300ms` × 6) plus `[tg]` (`tgAgeMs`, `parseMs`) and `[exec]` (`orderMs`, `posMs`, `totalMs`) logs.

## Verification Snapshot (Dec 29, 2026)

- Live one-shot test (`TEST-ONCE-1798549191850`) on `₹949.44` wallet (`10%` = `₹94.94` total margin):
  - **Layer 1 (`MARKET`):** `0.015` qty (`₹66.46` margin, `170 ms` latency)
  - **Layer 2 (`LIMIT`):** `0.006` qty at `3601` (`₹28.48` margin)
  - **Brackets (`+6` offset):** `SL = 3618` (`3612 + 6`), `TP4 = 3582` (`3576 + 6`), `status: "SL_TP_VERIFIED"`
  - **Timing:** `orderMs = 170`, `posMs = 718`, `totalMs = 7692` (includes 6s L2 fill-watch loop)
- Post-close state verified flat (`₹949.99` available, `₹0` locked, `0` open orders, `DCX-Copy-Trader-1` task `Running`).

## Problems Encountered & Solutions

### 1. Memory Overload & Unbounded State Growth
- **Problem:** Unbounded catch-up replays, repeated polling, and in-memory tracking risked memory/RAM growth during long sessions.
- **Solution:** Bounded startup catch-up (`CATCHUP_LIMIT = 20`), TTL- and size-capped `createSeenTracker()` (`SEEN_MSG_TTL_MS = 6h`, `MAX_SEEN_IDS = 500`), `pruneFingerprints()` cooldown cleanup, re-entrancy guards on offset refreshes, and paginated `GET /api/signals?page=1&limit=15`.

### 2. Missed / Dropped Telegram Messages (Including First Signal & Edits)
- **Problem:** Startup age drops skipped older signals before DeepSeek ever saw them, and in-place signal edits were not re-evaluated.
- **Solution:** Removed age-based drops from `listener.js` catch-up, added `EditedMessage` handling with `telegramMsgId:editDate` deduplication, and kept staleness checks (`STALE_ENTRY_MAX_AGE_SEC = 600`) strictly as an execution guard on `NEW_SIGNAL` after logging and parsing.

### 3. DeepSeek Parser `Invalid URL` Failure
- **Problem:** `parser.js` contained a Markdown-formatted endpoint string, causing Axios `TypeError: Invalid URL`.
- **Solution:** Normalized the endpoint to plain `https://api.deepseek.com/chat/completions`.

### 4. Dynamic Orderbook Spread Spikes (`>10` Offset) & SL Drift
- **Problem:** Tick-by-tick `coindcxPrice - spotPrice` swung widely (e.g., `4.2` to `12.02` / `16.18`), pushing `SELL` stop-losses too far away and distorting limit entry prices.
- **Solution:** Replaced dynamic spread tracking in execution with a deterministic static offset (`OFFSET_MODE=static`, `STATIC_PRICE_OFFSET=6`).

### 5. Resting Limit Orders Left Behind After `/api/position/close`
- **Problem:** Calling `POST /api/position/close` closes the active `MARKET` position and auto-cancels its TP/SL brackets, but leaves any unfilled Layer 2 `LIMIT` entry order open.
- **Solution:** Cancel any resting `LIMIT` entry order manually in CoinDCX Open Orders after closing a position, and confirm `locked` margin returns to `₹0` before the next signal.

### 6. Kill Switch Not Hard-Stopping Entries Before Execution
- **Problem:** Toggling the dashboard Kill Switch updated UI state, but execution paths needed an explicit pre-execution guard.
- **Solution:** Enforced `runtimeState.killSwitch` and `config.tradingEnabled` checks before `executeTwoLayerPlan` and inside the executor.

### 7. ~30–32s Signal-to-Order Delay on Live Signal (`#9927`)
- **Problem:** Message `#9927` reached MongoDB ~30s late while CoinDCX execution completed in ~1.5s.
- **Solution:** Isolated the bottleneck to pre-DB arrival (VM clock drift, Task Scheduler power/priority throttling, or Teleproto MTProto socket sleep). Added `[tg]`/`[exec]` timing logs and verified NTP drift (`w32tm /stripchart /computer:time.windows.com /samples:3 /dataonly`).

### 8. PowerShell / ESM Tooling Gotchas During Maintenance
- **Problem:** Running `dotenv/config` from repo root failed with `ERR_MODULE_NOT_FOUND`, pasting JS `export` lines into PowerShell threw `ParserError`, and running `npm --prefix frontend` failed because the app lives at `apps/frontend`.
- **Solution:** Use `./apps/backend/src/config/env.js` for one-off scripts, write files via PowerShell here-strings (`@' ... '@ | Set-Content ... -Encoding UTF8`), and build with `npm --prefix apps\frontend run build`.

## Operational Rules & Safety Notes

- Keep DeepSeek parsing active for **every** incoming Telegram message (`parseTelegramMessage`).
- Keep `STALE_ENTRY_MAX_AGE_SEC=600` for normal trading; only raise temporarily for controlled diagnostic replays and revert immediately.
- If CoinDCX rejects `notification: "email_notification"` on order creation, set `COINDCX_ORDER_NOTIFICATION=no_notification` in `.env` and restart.
- Turn **Kill Switch ON** before taking manual trades; `Close 50%` and `Close Full` act on the full `B-XAU_USDT` position, not just bot-opened layers.
- Always cancel resting Layer 2 `LIMIT` orders manually after closing a position via UI or `/api/position/close` so margin returns to `₹0`.
- Keep `.env`, Telegram sessions, and `_backup_*` folders out of Git (consider switching the GitHub repo visibility from **Public** to **Private**).
- Rebuild static assets (`npm --prefix apps\frontend run build`) after any `apps/frontend/src` edits before restarting the scheduled task.
