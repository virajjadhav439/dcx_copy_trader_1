# DCX-Copy-Trader-1

Automated XAU/USDT (`B-XAU_USDT`) futures copy-trading monitor and execution engine for CoinDCX (INR-M, isolated margin, `90x`), using a Teleproto Telegram listener, DeepSeek signal classification/parsing (every message parsed), MongoDB Atlas persistence, Socket.IO live updates, Windows toast alerts, and a React/Vite dashboard.

## Architecture & Key Files

- `apps/backend/src/server.js` — Express + Socket.IO server, `/api/status`, `/api/signals` (paginated), `/api/offset`, `/api/kill-switch`, `/api/position/close`, `handleIncomingTelegram` pipeline, `[tg]` timing logs (`tgAgeMs`, `parseMs`), and Windows toast notifications (`notifyTradePunch`) on `SL_TP_VERIFIED` / `CLOSED_FULL`.
- `apps/backend/src/services/telegram/listener.js` — Teleproto MTProto client, peer resolution, startup catch-up, `NewMessage` and `EditedMessage` handlers, bounded seen-ID tracker.
- `apps/backend/src/services/deepseek/parser.js` — DeepSeek API signal parser (`NEW_SIGNAL`, `TP_HIT`, `PROMOTION`, `COMMENTARY`, `TP_UPDATE`, `SL_UPDATE`, `CANCEL_SIGNAL`, `CLOSE_FULL`). Every incoming message passes through DeepSeek (no regex bypass).
- `apps/backend/src/services/market/offsetService.js` — CoinDCX orderbook mid-price + spot XAU/USD fetcher (kept for reference pricing / dashboard display only; not used for v1.1 SL/TP placement).
- `apps/backend/src/engine/executionEngine.js` — Signal validation, `N-2` TP selection (`TP3`), `computeOffset()` returning `0`, and 100% single-layer `MARKET` plan builder (`layer2.margin = 0`).
- `apps/backend/src/engine/executor.js` — 100% `MARKET` execution, tight `waitForPosition` polling (`300ms` × 6), ROE-based SL/TP computed directly from actual CoinDCX `fillPrice` (`-26.0%` ROE SL, `+36.6%` ROE TP at `90x`), and `[exec]` stage latency logs (`orderMs`, `posMs`, `totalMs`).
- `apps/backend/src/services/coindcx/orders.js` — CoinDCX futures order placement, market close, TP/SL updates, and `notification` field support (`email_notification` default via `COINDCX_ORDER_NOTIFICATION`).
- `apps/frontend/src/App.jsx` — Dashboard UI with Kill Switch, 50%/Full close controls, live balance/heartbeat cards, and paginated signals table.

## What Changed in v1.1

### 1. 100% Market Execution (Removed Layer 2 Limit Order)
- Switched `executionEngine.js` and `executor.js` from 50/50 `MARKET` + `LIMIT` two-layer execution to a single 100% `MARKET` order (`layer1.margin = totalMargin`, `layer2.margin = 0`).
- Eliminates unfilled Layer 2 limits and minimum order size splits on smaller INR-M balances.

### 2. Zero-Offset, Direct ROE-Based SL/TP From Fill Price
- Removed spot-to-CoinDCX offset from SL/TP placement (`computeOffset()` returns `0`, `selectedTp` is no longer shifted by `offset`).
- Both **SL** and **TP** are now computed directly from the actual CoinDCX position `fillPrice` (`avg_price || entry_price || refPrice`):
  - **Stop-Loss (SL):** `-26.0%` ROE (`0.26 / leverage`)
  - **Take-Profit (TP3 / `N-2`):** `+36.6%` ROE (`0.366 / leverage`, ~`1.41R` before fees)
- Guarantees SL/TP are always on the correct side of the fill price without `TP_SIDE_MISMATCH_SKIPPED` or offset spike drift.

### 3. Notifications (CoinDCX Order Notification + Windows Toast)
- Added `notification` parameter in `orders.js` (`COINDCX_ORDER_NOTIFICATION`, defaulting to `email_notification` per CoinDCX docs; app push notifications are managed in the CoinDCX mobile app).
- Added `notifyTradePunch()` in `server.js` to pop a Windows desktop toast notification when a trade reaches `SL_TP_VERIFIED` or `CLOSED_FULL`.

### 4. Latency Diagnostics & Faster Position Polling
- Tightened `waitForPosition()` polling in `executor.js` from `750ms` to `300ms` (6 attempts).
- Added `[tg]` (`tgAgeMs`, `parseMs`) and `[exec]` (`orderMs`, `posMs`, `totalMs`) stage timing logs to isolate Telegram/VM delivery lag vs. DeepSeek parsing vs. CoinDCX execution.
- Removed duplicate named exports (`computeOffset`, `selectTargetTP`, `validateSignal`, `buildLayerPlan`) from the bottom of `executor.js`.

## Problems Encountered & Solutions

### 1. Memory Overload & Unbounded State Growth
- **Problem:** Unbounded catch-up replays, repeated polling, and in-memory tracking risked memory/RAM growth during long sessions.
- **Solution:** Bounded startup catch-up (`CATCHUP_LIMIT = 20`), TTL- and size-capped `createSeenTracker()` (`SEEN_MSG_TTL_MS = 6h`, `MAX_SEEN_IDS = 500`), `pruneFingerprints()` cooldown cleanup, re-entrancy guards on offset refreshes, and paginated `GET /api/signals?page=1&limit=15` instead of loading large history blobs into the UI.

### 2. Missed / Dropped Telegram Messages (Including First Signal & Edits)
- **Problem:** Startup age drops (`MAX_CATCHUP_AGE_SEC = 120` / `900`) skipped older signals before DeepSeek ever saw them, and in-place signal edits were not re-evaluated.
- **Solution:** Removed age-based drops from `listener.js` catch-up, added `EditedMessage` handling with `telegramMsgId:editDate` deduplication, and kept staleness checks (`STALE_ENTRY_MAX_AGE_SEC = 600`) strictly as an execution guard on `NEW_SIGNAL` after logging and parsing.

### 3. DeepSeek Parser `Invalid URL` Failure
- **Problem:** `parser.js` contained a Markdown-formatted endpoint string (`[https://api.deepseek.com/chat/completions](...)`), causing Axios `TypeError: Invalid URL`.
- **Solution:** Normalized the endpoint to plain `https://api.deepseek.com/chat/completions` and verified parsing with a direct module smoke test.

### 4. CoinDCX Orderbook Spread Spikes & SL Drift (`>10` Offset)
- **Problem:** Tick-by-tick `coindcxPrice - spotPrice` swung widely (e.g., `4.2` to `12.02` / `16.18`), pushing `SELL` stop-losses too far away and distorting limit entry prices.
- **Solution:** Originally mitigated with a daily IST anchor and `OFFSET_BAND_MODE=upper` in `offsetService.js`. In **v1.1**, offset dependency was removed from execution completely in favor of direct ROE-based SL/TP from `fillPrice`.

### 5. Entry Anchor & TP Bracket Rejection on `SELL` Signals
- **Problem:** Layer 2 limit pricing and TP attachment risked side mismatches on CoinDCX futures (`TP/SL` showing `--` on TP when invalid).
- **Solution:** Originally enforced direction-aware anchoring (`SELL` -> `entry.min`, `BUY` -> `entry.max`) and a TP-side guard. In **v1.1**, 100% market execution + ROE-based brackets from `fillPrice` eliminate bracket side mismatches.

### 6. Kill Switch Not Hard-Stopping Entries Before Execution
- **Problem:** Toggling the dashboard Kill Switch updated UI state, but execution paths needed an explicit pre-execution guard.
- **Solution:** Enforced `runtimeState.killSwitch` and `config.tradingEnabled` checks before `executeTwoLayerPlan` and inside the executor.

### 7. ~30–32s Signal-to-Order Delay on Live Signal (`#9927`)
- **Problem:** Message `#9927` (`14:14:43` UTC) reached MongoDB `dbCreatedAt` at `14:15:13` UTC (~30s late), while CoinDCX execution completed in ~1.5s (`14:15:14.543` UTC). Direct execution smoke tests completed in 1–3 seconds.
- **Solution:** Isolated the bottleneck to pre-DB arrival (VM clock drift, Task Scheduler power/priority throttling, or Teleproto MTProto socket sleep). Added `[tg]`/`[exec]` timing logs and verified NTP drift (`w32tm /stripchart /computer:time.windows.com /samples:3 /dataonly`).

### 8. PowerShell / ESM Tooling Gotchas During Maintenance
- **Problem:** Running `dotenv/config` from the repo root failed with `ERR_MODULE_NOT_FOUND` (installed under backend), pasting JS `export` lines into PowerShell threw `ParserError`, duplicate exports in `executor.js` risked boot errors, and running `npm --prefix frontend` failed because the app lives at `apps/frontend`.
- **Solution:** Use `./apps/backend/src/config/env.js` for one-off DB scripts, write files via PowerShell here-strings (`@' ... '@ | Set-Content ... -Encoding UTF8`), and build with `npm --prefix apps\frontend run build`.

## Operational Rules & Safety Notes

- Keep DeepSeek parsing active for **every** incoming Telegram message (`parseTelegramMessage`).
- Keep `STALE_ENTRY_MAX_AGE_SEC=600` for normal trading; only raise temporarily for controlled diagnostic replays and revert immediately.
- If CoinDCX rejects `notification: "email_notification"` on order creation, set `COINDCX_ORDER_NOTIFICATION=no_notification` in `.env` and restart.
- Turn **Kill Switch ON** before taking manual trades; `Close 50%` and `Close Full` act on the full `B-XAU_USDT` position, not just bot-opened layers.
- Rebuild static assets (`npm --prefix apps\frontend run build`) after any `apps/frontend/src` edits before restarting the scheduled task.
