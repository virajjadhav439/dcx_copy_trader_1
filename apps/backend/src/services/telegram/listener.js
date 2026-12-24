import { TelegramClient } from "teleproto";
import { StringSession } from "teleproto/sessions/index.js";
import { NewMessage } from "teleproto/events/index.js";
import { config } from "../../config/env.js";

export async function startTelegramListener(onMessage) {
  if (!config.telegram.apiId || !config.telegram.apiHash || !config.telegram.session) {
    throw new Error("Telegram credentials or TELEGRAM_SESSION missing");
  }

  const client = new TelegramClient(
    new StringSession(config.telegram.session),
    config.telegram.apiId,
    config.telegram.apiHash,
    { connectionRetries: 10, autoReconnect: true }
  );

  await client.connect();

  const targetGroupId = String(config.telegram.groupId).replace("-100", "");

  client.addEventHandler(async (event) => {
    const msg = event.message;
    if (!msg || !msg.message) return;

    const chatIdStr = String(msg.chatId || "").replace("-100", "");
    const peerChannelId = String(msg.peerId?.channelId || "");
    if (chatIdStr !== targetGroupId && peerChannelId !== targetGroupId) return;

    await onMessage({
      telegramMsgId: String(msg.id),
      replyToMsgId: msg.replyTo?.replyToMsgId ? String(msg.replyTo.replyToMsgId) : null,
      senderId: msg.senderId ? String(msg.senderId) : null,
      messageDate: new Date((msg.date || Math.floor(Date.now() / 1000)) * 1000),
      editDate: msg.editDate ? new Date(msg.editDate * 1000) : null,
      rawText: msg.message,
    });
  }, new NewMessage({}));

  return client;
}
