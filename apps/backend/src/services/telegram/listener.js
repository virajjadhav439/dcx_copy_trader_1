import { TelegramClient } from "teleproto";
import { StringSession } from "teleproto/sessions/index.js";
import { NewMessage, EditedMessage } from "teleproto/events/index.js";
import { config } from "../../config/env.js";

const CATCHUP_LIMIT = 20;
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
    has(key) { prune(); return seen.has(key); },
    mark(key) { prune(); seen.set(key, Date.now()); },
  };
}

function extractNormalizedChatId(msg) {
  const raw =
    msg?.chatId ??
    msg?.peerId?.channelId ??
    msg?.peerId?.chatId ??
    msg?.peerId?.userId ??
    "";
  return String(raw).replace(/^-100/, "");
}

function normalizeMessagePayload(msg, targetGroupId, isCatchup = false) {
  if (!msg || !msg.message) return null;
  const chatIdStr = extractNormalizedChatId(msg);
  const peerChannelId = String(msg.peerId?.channelId || "").replace(/^-100/, "");
  if (chatIdStr !== targetGroupId && peerChannelId !== targetGroupId) return null;

  const editTs = msg.editDate ? Number(msg.editDate) : 0;
  return {
    telegramMsgId: String(msg.id),
    dedupKey: `${msg.id}:${editTs}`,
    replyToMsgId: msg.replyTo?.replyToMsgId ? String(msg.replyTo.replyToMsgId) : null,
    senderId: msg.senderId ? String(msg.senderId) : null,
    messageDate: new Date((msg.date || Math.floor(Date.now() / 1000)) * 1000),
    editDate: msg.editDate ? new Date(editTs * 1000) : null,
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

  // 1. Startup catch-up: NO age drop so missed signals (like 06:39) still get logged & parsed by DeepSeek
  try {
    const peer = await resolveChannelPeer(client, config.telegram.groupId);
    const recentMsgs = await client.getMessages(peer, { limit: CATCHUP_LIMIT });
    for (const msg of [...(recentMsgs || [])].reverse()) {
      if (!msg?.id || !msg?.message) continue;
      const payload = normalizeMessagePayload(msg, targetGroupId, true);
      if (!payload || seenTracker.has(payload.dedupKey)) continue;
      seenTracker.mark(payload.dedupKey);
      await onMessage(payload);
    }
  } catch (err) {
    console.warn("[telegram] startup catch-up skipped:", err?.message || err);
  }

  // 2. Live new messages
  client.addEventHandler(async (event) => {
    const payload = normalizeMessagePayload(event.message, targetGroupId, false);
    if (!payload || seenTracker.has(payload.dedupKey)) return;
    seenTracker.mark(payload.dedupKey);
    await onMessage(payload);
  }, new NewMessage({}));

  // 3. Edited messages (catches edits/updates if a provider modifies a signal in place)
  client.addEventHandler(async (event) => {
    const payload = normalizeMessagePayload(event.message, targetGroupId, false);
    if (!payload || seenTracker.has(payload.dedupKey)) return;
    seenTracker.mark(payload.dedupKey);
    await onMessage(payload);
  }, new EditedMessage({}));

  return client;
}