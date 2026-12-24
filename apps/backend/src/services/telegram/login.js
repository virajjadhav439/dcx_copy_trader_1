import readline from "readline";
import { TelegramClient } from "teleproto";
import { StringSession } from "teleproto/sessions/index.js";
import { config } from "../../config/env.js";

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise((res) => rl.question(q, res));

async function main() {
  if (!config.telegram.apiId || !config.telegram.apiHash) {
    throw new Error("TELEGRAM_API_ID or TELEGRAM_API_HASH missing in .env");
  }

  const client = new TelegramClient(
    new StringSession(config.telegram.session || ""),
    config.telegram.apiId,
    config.telegram.apiHash,
    { connectionRetries: 5 }
  );

  await client.start({
    phoneNumber: async () => await ask("Enter your phone number (with +91): "),
    password: async () => await ask("Enter your 2FA password (if any): "),
    phoneCode: async () => await ask("Enter the OTP code sent to Telegram: "),
    onError: (err) => console.error("Auth error:", err),
  });

  console.log("\n✅ Logged in successfully!");
  console.log("\nCopy this line into your root .env file:\n");
  console.log(`TELEGRAM_SESSION=${client.session.save()}\n`);

  const dialogs = await client.getDialogs({ limit: 50 });
  const targetId = String(config.telegram.groupId).replace("-100", "");
  const match = dialogs.find((d) => String(d.id).includes(targetId) || String(d.entity?.id) === targetId);
  if (match) {
    console.log(`✅ Found target group: "${match.title}" | id=${match.id}`);
  } else {
    console.log("⚠️ Group ID not found in first 50 dialogs. Here are your groups/channels:");
    dialogs
      .filter((d) => d.isGroup || d.isChannel)
      .slice(0, 15)
      .forEach((d) => console.log(`  - ${d.title} | id=${d.id}`));
  }

  rl.close();
  await client.disconnect();
  process.exit(0);
}

main().catch((err) => {
  console.error("Login failed:", err.message);
  rl.close();
  process.exit(1);
});


