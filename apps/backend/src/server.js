import http from "http";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import { Server } from "socket.io";
import { config } from "./config/env.js";
import { connectMongo } from "./config/db.js";
import { Signal } from "./models/Signal.js";
import { startTelegramListener } from "./services/telegram/listener.js";
import { parseTelegramMessage } from "./services/deepseek/parser.js";
import { validateSignal, buildLayerPlan } from "./engine/executionEngine.js";
import { executeTwoLayerPlan } from "./engine/executor.js";
import { closePositionMarket, updateOpenPositionTpsl, hasOpenPosition } from "./services/coindcx/orders.js";
import { fetchFuturesWallets } from "./services/coindcx/client.js";
import { getMarketOffset } from "./services/market/offsetService.js";

import { execFile } from "child_process";

function notifyTradePunch(title, message) {
  const safeTitle = String(title || "DCX Copy Trader").replace(/'/g, "''");
  const safeMsg = String(message || "").replace(/'/g, "''");
  const ps = `
    [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
    $tpl = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
    $nodes = $tpl.GetElementsByTagName('text')
    $nodes.Item(0).AppendChild($tpl.CreateTextNode('${safeTitle}')) | Out-Null
    $nodes.Item(1).AppendChild($tpl.CreateTextNode('${safeMsg}')) | Out-Null
    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('DCX-Copy-Trader-1').Show([Windows.UI.Notifications.ToastNotification]::new($tpl))
  `;
  execFile("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-Command", ps], () => {});
}
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, "../../frontend/dist");

const app = express();
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

const executionLocks = new Map();
const recentEntryFingerprints = new Map();
const ENTRY_COOLDOWN_MS = 10 * 60 * 1000;
const STALE_ENTRY_MAX_AGE_SEC = 600;

function pruneFingerprints(now = Date.now()) {
  for (const [key, ts] of recentEntryFingerprints.entries()) {
    if (now - ts >= ENTRY_COOLDOWN_MS) {
      recentEntryFingerprints.delete(key);
    }
  }
}

async function withSymbolLock(symbol, fn) {
  const prev = executionLocks.get(symbol) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current);
  executionLocks.set(symbol, chained);
  try {
    return await fn();
  } finally {
    release();
    if (executionLocks.get(symbol) === chained) {
      executionLocks.delete(symbol);
    }
  }
}

const runtimeState = {
  telegramConnected: false,
  mongoConnected: false,
  tradingEnabled: config.tradingEnabled,
  killSwitch: false,
  lastHeartbeat: null,
  lastMessage: null,
  latestOffset: null,
  futuresBalance: { available: null, locked: null, currency: "INR", updatedAt: null },
};

async function refreshBalance(runtimeStateRef) {
  try {
    const wallets = await fetchFuturesWallets();
    const inrWallet = Array.isArray(wallets)
      ? wallets.find((w) => w.currency_short_name === "INR" || w.currency === "INR")
      : null;
    if (inrWallet) {
      runtimeStateRef.futuresBalance = {
        available: Number(inrWallet.balance ?? inrWallet.available_balance ?? 0),
        locked: Number(inrWallet.locked_balance ?? 0),
        currency: "INR",
        updatedAt: new Date().toISOString(),
      };
    }
  } catch {
    // keep last known balance
  }
}

app.get("/api/status", async (_req, res) => {
  const recent = await Signal.find().sort({ createdAt: -1 }).limit(30).lean();
  res.json({ state: runtimeState, signals: recent });
});

app.get("/api/signals", async (req, res) => {
  const page = Math.max(1, Number.parseInt(req.query?.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(req.query?.limit, 10) || 15));
  const skip = (page - 1) * limit;

  const [signals, total] = await Promise.all([
    Signal.find().sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Signal.countDocuments(),
  ]);

  res.json({
    signals,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    },
  });
});

app.get("/api/offset", async (_req, res) => {
  const info = await getMarketOffset();
  runtimeState.latestOffset = info;
  res.json(info);
});

app.post("/api/kill-switch", (req, res) => {
  runtimeState.killSwitch = Boolean(req.body?.enabled);
  io.emit("state:update", runtimeState);
  res.json({ killSwitch: runtimeState.killSwitch });
});

app.post("/api/position/close", async (req, res) => {
  const rawFraction = req.body?.fraction ?? req.body?.pct ?? 1;
  const fraction = Number(rawFraction > 1 ? rawFraction / 100 : rawFraction);
  const requestedPair = req.body?.pair || req.body?.symbol || config.coindcx.symbol;
  const pair = requestedPair === "XAU-USDT" ? config.coindcx.symbol : requestedPair;

  if (!Number.isFinite(fraction) || fraction <= 0 || fraction > 1) {
    return res.status(400).json({ ok: false, error: "INVALID_FRACTION" });
  }

  try {
    const result = await withSymbolLock(pair, async () => {
      return closePositionMarket({ pair, fraction });
    });

    if (result?.skipped) {
      return res.status(409).json({ ok: false, error: result.reason, result });
    }
    if (result?.ok === false) {
      return res.status(400).json({ ok: false, error: result.reason || "CLOSE_REJECTED", result });
    }

    await refreshBalance(runtimeState);
    io.emit("state:update", runtimeState);
    return res.json({ ok: true, pair, fraction, exchange: result });
  } catch (err) {
    const detail = err?.response?.data || err?.message || "CLOSE_FAILED";
    console.error("[api] /api/position/close failed:", detail);
    return res.status(500).json({ ok: false, error: detail });
  }
});

if (fs.existsSync(path.join(distDir, "index.html"))) {
  app.use(express.static(distDir));
  app.get(/.*/, (_req, res) => {
    res.sendFile(path.join(distDir, "index.html"));
  });
}

async function handleIncomingTelegram(payload) {
  const existing = await Signal.findOne({ telegramMsgId: payload.telegramMsgId }).lean();
  const sameEdit =
    existing &&
    String(existing.editDate ? new Date(existing.editDate).getTime() : 0) ===
      String(payload.editDate ? new Date(payload.editDate).getTime() : 0) &&
    existing.rawText === payload.rawText;

  if (existing && sameEdit && existing.status !== "RECEIVED") return;

  const { dedupKey, ...signalFields } = payload;
  const doc = existing
    ? await Signal.findOneAndUpdate(
        { telegramMsgId: payload.telegramMsgId },
        { $set: { ...signalFields, status: "RECEIVED" } },
        { new: true }
      )
    : await Signal.create({ ...signalFields, status: "RECEIVED" });

  runtimeState.lastMessage = {
    id: doc.telegramMsgId,
    at: doc.messageDate,
    preview: doc.rawText.slice(0, 120),
  };
  io.emit("signal:new", doc);

  try {
    const tParse0 = Date.now();
    const parsed = await parseTelegramMessage(doc.rawText);
    const parseMs = Date.now() - tParse0;
    const tgAgeMs = doc.messageDate ? Date.now() - new Date(doc.messageDate).getTime() : -1;
    console.log(`[tg] msg=${doc.telegramMsgId} type=${parsed?.message_type || "UNKNOWN"} tgAgeMs=${tgAgeMs} parseMs=${parseMs}`);
    doc.messageType = parsed?.message_type || "UNKNOWN";
    doc.parsed = parsed;
    doc.status = "PARSED";

    const isFullClose =
      doc.messageType === "CLOSE_FULL" ||
      doc.messageType === "FULL_CLOSE" ||
      doc.messageType === "IMMEDIATE_CLOSE";

    if (isFullClose) {
      await withSymbolLock(config.coindcx.symbol, async () => {
        const closeRes = await closePositionMarket({ pair: config.coindcx.symbol, fraction: 1 });
        doc.status = closeRes?.skipped ? "CLOSE_SKIPPED" : "CLOSED_FULL";
        doc.exchangeOrders = [{ layer: "CLOSE_FULL", fraction: 1, response: closeRes }];
        doc.rejectionReason = closeRes?.skipped ? closeRes.reason : null;
        await doc.save();
      io.emit("signal:update", doc);
      if (doc.status === "SL_TP_VERIFIED" || doc.status === "CLOSED_FULL") {
        notifyTradePunch(
          `DCX ${doc.status}`,
          `Msg #${doc.telegramMsgId} | ${parsed?.direction || ""} | TP/SL synced`
        );
      }
      });
      return;
    }

    if (doc.messageType === "TP_UPDATE" || doc.messageType === "SL_UPDATE") {
      const offsetInfo = runtimeState.latestOffset || (await getMarketOffset());
      const offset = Number(offsetInfo?.offset || 0);
      const nextTp =
        doc.messageType === "TP_UPDATE" && Array.isArray(parsed?.take_profits) && parsed.take_profits.length
          ? Number((parsed.take_profits[parsed.take_profits.length - 1] + offset).toFixed(2))
          : undefined;
      const nextSl =
        doc.messageType === "SL_UPDATE" && typeof parsed?.stop_loss === "number"
          ? Number((parsed.stop_loss + offset).toFixed(2))
          : undefined;

      await withSymbolLock(config.coindcx.symbol, async () => {
        const res = await updateOpenPositionTpsl({
          pair: config.coindcx.symbol,
          takeProfitPrice: nextTp,
          stopLossPrice: nextSl,
        });
        doc.status = res?.ok ? "TPSL_UPDATED" : "TPSL_UPDATE_SKIPPED";
        doc.rejectionReason = res?.ok ? null : res?.reason || "TPSL_UPDATE_FAILED";
        doc.exchangeOrders = [{ layer: doc.messageType, response: res }];
        await doc.save();
      io.emit("signal:update", doc);
      if (doc.status === "SL_TP_VERIFIED" || doc.status === "CLOSED_FULL") {
        notifyTradePunch(
          `DCX ${doc.status}`,
          `Msg #${doc.telegramMsgId} | ${parsed?.direction || ""} | TP/SL synced`
        );
      }
      });
      return;
    }

    if (doc.messageType === "CANCEL_SIGNAL") {
      const { open } = await hasOpenPosition(config.coindcx.symbol);
      doc.status = open ? "CANCEL_IGNORED_OPEN_POS" : "CANCELLED";
      doc.rejectionReason = open ? "POSITION_ALREADY_OPEN" : null;
      await doc.save();
      io.emit("signal:update", doc);
      if (doc.status === "SL_TP_VERIFIED" || doc.status === "CLOSED_FULL") {
        notifyTradePunch(
          `DCX ${doc.status}`,
          `Msg #${doc.telegramMsgId} | ${parsed?.direction || ""} | TP/SL synced`
        );
      }
      return;
    }

    if (doc.messageType !== "NEW_SIGNAL") {
      doc.status = "IGNORED";
      doc.rejectionReason = `NON_ENTRY_TYPE_${doc.messageType}`;
      await doc.save();
      io.emit("signal:update", doc);
      if (doc.status === "SL_TP_VERIFIED" || doc.status === "CLOSED_FULL") {
        notifyTradePunch(
          `DCX ${doc.status}`,
          `Msg #${doc.telegramMsgId} | ${parsed?.direction || ""} | TP/SL synced`
        );
      }
      return;
    }

    const ageSec = doc.messageDate
      ? (Date.now() - new Date(doc.messageDate).getTime()) / 1000
      : 0;
    if (payload.isCatchup && ageSec > STALE_ENTRY_MAX_AGE_SEC) {
      doc.status = "IGNORED";
      doc.rejectionReason = `STALE_CATCHUP_SIGNAL_${Math.round(ageSec)}s`;
      await doc.save();
      io.emit("signal:update", doc);
      if (doc.status === "SL_TP_VERIFIED" || doc.status === "CLOSED_FULL") {
        notifyTradePunch(
          `DCX ${doc.status}`,
          `Msg #${doc.telegramMsgId} | ${parsed?.direction || ""} | TP/SL synced`
        );
      }
      return;
    }

    const validation = validateSignal(parsed, config);
    if (!validation.ok) {
      doc.status = "REJECTED";
      doc.rejectionReason = validation.reason;
      await doc.save();
      io.emit("signal:update", doc);
      if (doc.status === "SL_TP_VERIFIED" || doc.status === "CLOSED_FULL") {
        notifyTradePunch(
          `DCX ${doc.status}`,
          `Msg #${doc.telegramMsgId} | ${parsed?.direction || ""} | TP/SL synced`
        );
      }
      return;
    }

    pruneFingerprints();
    const fingerprint = `${parsed.symbol || "XAUUSD"}:${parsed.direction}:${parsed.entry?.min}:${parsed.entry?.max}:${parsed.stop_loss}`;
    const lastSeen = recentEntryFingerprints.get(fingerprint) || 0;
    if (Date.now() - lastSeen < ENTRY_COOLDOWN_MS) {
      doc.status = "REJECTED";
      doc.rejectionReason = "DUPLICATE_SIGNAL_COOLDOWN";
      await doc.save();
      io.emit("signal:update", doc);
      if (doc.status === "SL_TP_VERIFIED" || doc.status === "CLOSED_FULL") {
        notifyTradePunch(
          `DCX ${doc.status}`,
          `Msg #${doc.telegramMsgId} | ${parsed?.direction || ""} | TP/SL synced`
        );
      }
      return;
    }

    if (runtimeState.killSwitch || !config.tradingEnabled) {
      doc.status = runtimeState.killSwitch ? "PAUSED_KILL_SWITCH" : "SKIPPED_TRADING_DISABLED";
      doc.rejectionReason = runtimeState.killSwitch ? "KILL_SWITCH_ACTIVE" : "TRADING_ENABLED_FALSE";
      await doc.save();
      io.emit("signal:update", doc);
      if (doc.status === "SL_TP_VERIFIED" || doc.status === "CLOSED_FULL") {
        notifyTradePunch(
          `DCX ${doc.status}`,
          `Msg #${doc.telegramMsgId} | ${parsed?.direction || ""} | TP/SL synced`
        );
      }
      return;
    }

    await withSymbolLock(config.coindcx.symbol, async () => {
      const marketOffset = await getMarketOffset();
      runtimeState.latestOffset = marketOffset;
      const offset = marketOffset.offset;

      let capital = config.risk.fallbackCapital;
      try {
        const wallets = await fetchFuturesWallets();
        const inrWallet = Array.isArray(wallets)
          ? wallets.find((w) => w.currency_short_name === "INR" || w.currency === "INR")
          : null;
        if (inrWallet && Number(inrWallet.balance) > 0) capital = Number(inrWallet.balance);
      } catch {
        // keep fallback capital
      }

      const adjustedEntry = {
        min: Number((parsed.entry.min + offset).toFixed(2)),
        max: Number((parsed.entry.max + offset).toFixed(2)),
      };

      doc.offsetApplied = offset;
      doc.selectedTp = Number(Number(validation.selectedTp).toFixed(2));
      doc.layerPlan = buildLayerPlan(capital, config.risk, parsed.direction, adjustedEntry, offset);
      doc.status = "VALIDATED";

      const execResult = await executeTwoLayerPlan({
        doc,
        parsed,
        offset,
        runtimeState,
      });

      doc.exchangeOrders = execResult.orders || [];
      if (execResult.status) doc.status = execResult.status;
      doc.rejectionReason = execResult.reason || null;

      if (execResult.ok || execResult.status === "POSITION_ALREADY_OPEN") {
        recentEntryFingerprints.set(fingerprint, Date.now());
      }

      await doc.save();
      io.emit("signal:update", doc);
      if (doc.status === "SL_TP_VERIFIED" || doc.status === "CLOSED_FULL") {
        notifyTradePunch(
          `DCX ${doc.status}`,
          `Msg #${doc.telegramMsgId} | ${parsed?.direction || ""} | TP/SL synced`
        );
      }
    });
  } catch (err) {
    doc.status = "REJECTED";
    doc.rejectionReason = `PIPELINE_ERROR: ${err.message}`;
    await doc.save();
      io.emit("signal:update", doc);
      if (doc.status === "SL_TP_VERIFIED" || doc.status === "CLOSED_FULL") {
        notifyTradePunch(
          `DCX ${doc.status}`,
          `Msg #${doc.telegramMsgId} | ${parsed?.direction || ""} | TP/SL synced`
        );
      }
  }
}

async function boot() {
  await connectMongo();
  runtimeState.mongoConnected = true;

  await startTelegramListener(handleIncomingTelegram);
  runtimeState.telegramConnected = true;

  const refreshOffset = async () => {
    try {
      runtimeState.latestOffset = await getMarketOffset();
    } catch {
      // ignore transient feed error
    }
  };
  await refreshOffset();
  await refreshBalance(runtimeState);

  setInterval(() => {
    void refreshBalance(runtimeState);
  }, 15000);

  let offsetBusy = false;
  setInterval(async () => {
    if (offsetBusy) return;
    offsetBusy = true;
    try {
      await refreshOffset();
    } finally {
      offsetBusy = false;
    }
  }, 2000);

  setInterval(() => {
    runtimeState.lastHeartbeat = new Date().toISOString();
    io.emit("heartbeat", { at: runtimeState.lastHeartbeat, state: runtimeState });
  }, 15000);

  server.listen(config.port, () => {
    console.log(`DCX Copy Trader 1 listening on http://localhost:${config.port}`);
  });
}

boot().catch((err) => {
  console.error("Boot failed:", err.message);
  process.exit(1);
});


