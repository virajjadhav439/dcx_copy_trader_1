import crypto from "crypto";
import axios from "axios";
import { config } from "../../config/env.js";

function signPayload(bodyObj) {
  const payload = JSON.stringify(bodyObj);
  const signature = crypto
    .createHmac("sha256", config.coindcx.apiSecret)
    .update(payload)
    .digest("hex");
  return { payload, signature };
}

export async function fetchFuturesWallets() {
  const body = { timestamp: Date.now() };
  const { payload, signature } = signPayload(body);

  const { data } = await axios({
    method: "GET",
    url: `${config.coindcx.baseUrl}/exchange/v1/derivatives/futures/wallets`,
    data: payload,
    headers: {
      "Content-Type": "application/json",
      "X-AUTH-APIKEY": config.coindcx.apiKey,
      "X-AUTH-SIGNATURE": signature,
    },
    timeout: 10000,
  });
  return data;
}
