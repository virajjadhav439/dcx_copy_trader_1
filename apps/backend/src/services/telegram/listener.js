import { TelegramClient } from "teleproto";
import { StringSession } from "teleproto/sessions/index.js";
import { NewMessage } from "teleproto/events/index.js";
import { config } from "../../config/env.js";

const MAX_CATCHUP_AGE_SEC = 900;
const SEEN_MSG_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_SEEN_IDS = 500;

function createSeenTracker() {
  const seen = new Map();
  const prune = () => {
    const cutoff = Date.now() - SEEN_MSG_TTL_MS;
    for (const [id, ts] of seen.entries()) {
      if (ts < cutoff) seen.delete(id);
    }
    while (seen.size > MAX_SEEN_IDS) {
      const oldestKey = seen.keys().next().value;
      seen.delete(oldestKey);
    }
  };
  return {
    has(id) { prune(); return seen.has(id); },
    mark(id) { prune(); seen.set(id, Date.now()); },
  };
}

function normalizeMessagePayload(msg, targetGroupId, isCatchup = false) {
  if (!msg || !msg.message) return null;
  const chatIdStr = String(msg.chatId || "").replace("-100", "");
  const peerChannelId = String(msg.peerId?.channelId || "");
  if (chatIdStr !== targetGroupId && peerChannelId !== targetGroupId) return null;
  return {
    telegramMsgId: String(msg.id),
    replyToMsgId: msg.replyTo?.replyToMsgId ? String(msg.replyTo.replyToMsgId) : null,
    senderId: msg.senderId ? String(msg.senderId) : null,
    messageDate: new Date((msg.date || Math.floor(Date.now() / 1000)) * 1000),
    editDate: msg.editDate ? new Date(msg.editDate * 1000) : null,
    rawText: msg.message,
    isCatchup,
  };
}

async function resolveChannelPeer(client, rawGroupId) {
  const clean = String(rawGroupId || "").trim();
  const numeric = clean.replace(/^-100/, "");
  const candidates = [
    clean.startsWith("-100") ? clean : `-100${numeric}`,
    numeric,
  ];

  for (const candidate of candidates) {
    try {
      return await client.getInputEntity(candidate);
    } catch {
      // try next candidate or hydrate dialogs below
    }
  }

  await client.getDialogs({ limit: 100 });

  for (const candidate of candidates) {
    try {
      return await client.getInputEntity(candidate);
    } catch {
      // fall through
    }
  }

  throw new Error(`Unable to resolve Telegram peer for groupId=${rawGroupId}`);
}

export async function startTelegramListener(onMessage) {
  if (!config.telegram.apiId || !config.telegram.apiHash || !config.telegram.session) {
    throw new Error("Telegram credentials or TELEGRAM_SESSION missing");
  }

  const client = new TelegramClient(
    new StringSession(config.telegram.session),
    config.telegram.apiId,
    config.telegram.apiHash,
    {
      connectionRetries: 5,
      retryDelay: 2000,
      autoReconnect: true,
      useIPV6: false,
      requestRetries: 2,
    }
  );

  await client.connect();

  const targetGroupId = String(config.telegram.groupId).replace("-100", "");
  const seenTracker = createSeenTracker();

  try {
    const peer = await resolveChannelPeer(client, config.telegram.groupId);
    const recentMsgs = await client.getMessages(peer, { limit: 5 });
    const nowSec = Math.floor(Date.now() / 1000);
    for (const msg of [...(recentMsgs || [])].reverse()) {
      if (!msg?.id || !msg?.message) continue;
      if (nowSec - (msg.date || 0) > MAX_CATCHUP_AGE_SEC) continue;
      const payload = normalizeMessagePayload(msg, targetGroupId, true);
      if (!payload || seenTracker.has(payload.telegramMsgId)) continue;
      seenTracker.mark(payload.telegramMsgId);
      await onMessage(payload);
    }
  } catch (err) {
    console.warn("[telegram] startup catch-up skipped:", err?.message || err);
  }

  client.addEventHandler(async (event) => {
    const payload = normalizeMessagePayload(event.message, targetGroupId, false);
    if (!payload || seenTracker.has(payload.telegramMsgId)) return;
    seenTracker.mark(payload.telegramMsgId);
    await onMessage(payload);
  }, new NewMessage({}));

  return client;
}

