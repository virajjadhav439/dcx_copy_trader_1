# DCX-Copy-Trader-1

Automated XAU/USDT (`B-XAU_USDT`) futures copy-trading monitor and execution engine for CoinDCX (INR-M, isolated margin), using a Teleproto Telegram listener, DeepSeek signal classification/parsing, MongoDB Atlas persistence, Socket.IO live updates, and a React/Vite dashboard.

## Architecture & Key Files

- `apps/backend/src/server.js` — Express + Socket.IO server, `/api/status`, `/api/signals` (paginated), `/api/offset`, `/api/kill-switch`, `/api/position/close`, and `handleIncomingTelegram` pipeline.
- `apps/backend/src/services/telegram/listener.js` — Teleproto MTProto client, peer resolution, startup catch-up, `NewMessage` and `EditedMessage` handlers, bounded seen-ID tracker.
- `apps/backend/src/services/deepseek/parser.js` — DeepSeek API signal parser (`NEW_SIGNAL`, `TP_HIT`, `PROMOTION`, `COMMENTARY`, `TP_UPDATE`, `SL_UPDATE`, `CANCEL_SIGNAL`, `CLOSE_FULL`).
- `apps/backend/src/services/market/offsetService.js` — CoinDCX orderbook mid-price + spot XAU/USD fetcher, daily IST anchor, band clamping, and upper-bound protective offset calculation.
- `apps/backend/src/engine/executionEngine.js` — Signal validation, `N-2` TP selection, and 50/50 two-layer margin plan builder.
- `apps/backend/src/engine/executor.js` — Two-layer execution (`MARKET` + `LIMIT`), direction-aware anchoring, and TP-side bracket guard.
- `apps/backend/src/services/coindcx/orders.js` — CoinDCX futures order placement, market close, and TP/SL updates.
- `apps/frontend/src/App.jsx` — Dashboard UI with Kill Switch, 50%/Full close controls, live balance/heartbeat cards, and paginated signals table.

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
- **Problem:** Tick-by-tick `coindcxPrice - spotPrice` swung widely (e.g., `4.2` to `12.02` / `16.18`), pushing `SELL` stop-losses too far away (such as `3665.36`) and distorting limit entry prices.
- **Solution:** Hardened orderbook/ticker parsing in `offsetService.js` and added a daily IST anchor with `OFFSET_BAND_MODE=upper`, `OFFSET_LOWER_BAND_USD`, `OFFSET_UPPER_BAND_USD`, `OFFSET_UPPER_PAD_USD`, and optional `DAILY_OFFSET_OVERRIDE`.

### 5. Entry Anchor & TP Bracket Rejection on `SELL` Signals
- **Problem:** Layer 2 limit pricing and TP attachment risked side mismatches on CoinDCX futures (`TP/SL` showing `--` on TP when invalid).
- **Solution:** Enforced direction-aware anchoring (`SELL` -> `entry.min`, `BUY` -> `entry.max`) across `executionEngine.js` and `executor.js`, and added a TP-side guard before calling `setPositionTpsl` so an invalid TP cannot break the bracket.

### 6. Kill Switch Not Hard-Stopping Entries Before Execution
- **Problem:** Toggling the dashboard Kill Switch updated UI state, but execution paths needed an explicit pre-execution guard.
- **Solution:** Enforced `runtimeState.killSwitch` and `config.tradingEnabled` checks before `executeTwoLayerPlan` and inside the executor.

### 7. PowerShell / ESM Tooling Gotchas During Maintenance
- **Problem:** Running `dotenv/config` from the repo root failed with `ERR_MODULE_NOT_FOUND` (installed under backend), pasting JS `export` lines into PowerShell threw `ParserError`, and running `npm --prefix frontend` failed because the app lives at `apps/frontend`.
- **Solution:** Use `./apps/backend/src/config/env.js` for one-off DB scripts, write files via PowerShell here-strings (`@' ... '@ | Set-Content ... -Encoding UTF8`), and build with `npm --prefix apps\frontend run build`.

## Operational Rules & Safety Notes

- Keep `STALE_ENTRY_MAX_AGE_SEC=600` for normal trading; only raise temporarily for controlled diagnostic replays and revert immediately.
- Leave `DAILY_OFFSET_OVERRIDE=` empty for daily auto-seeding unless intentionally pinning a test anchor.
- Turn **Kill Switch ON** before taking manual trades; `Close 50%` and `Close Full` act on the full `B-XAU_USDT` position, not just bot-opened layers.
- Rebuild static assets (`npm --prefix apps\frontend run build`) after any `apps/frontend/src` edits before restarting the scheduled task.
