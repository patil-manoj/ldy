const IV = "@@@@&&&&####$$$$";
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function toHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(left, right) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

async function sha256(value) {
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value))));
}

async function encryptionKey(merchantKey) {
  const rawKey = encoder.encode(String(merchantKey || ""));
  if (rawKey.length !== 16) {
    throw new Error("Paytm merchant key must be exactly 16 bytes for AES-128-CBC.");
  }
  return crypto.subtle.importKey("raw", rawKey, { name: "AES-CBC" }, false, ["encrypt", "decrypt"]);
}

export async function generatePaytmChecksum(body, merchantKey, salt) {
  const bodyString = typeof body === "string" ? body : JSON.stringify(body);
  const checksumSalt = salt || toBase64(crypto.getRandomValues(new Uint8Array(3)));
  if (!/^[A-Za-z0-9+/]{4}$/.test(checksumSalt)) throw new Error("Invalid Paytm checksum salt.");
  const digest = await sha256(bodyString + "|" + checksumSalt);
  const key = await encryptionKey(merchantKey);
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-CBC", iv: encoder.encode(IV) },
    key,
    encoder.encode(digest + checksumSalt)
  );
  return toBase64(new Uint8Array(encrypted));
}

export async function verifyPaytmChecksum(body, merchantKey, checksum) {
  try {
    const key = await encryptionKey(merchantKey);
    const decrypted = await crypto.subtle.decrypt(
      { name: "AES-CBC", iv: encoder.encode(IV) },
      key,
      fromBase64(checksum)
    );
    const plaintext = decoder.decode(decrypted);
    const salt = plaintext.slice(-4);
    if (salt.length !== 4) return false;
    const bodyString = typeof body === "string" ? body : JSON.stringify(body);
    const expected = (await sha256(bodyString + "|" + salt)) + salt;
    return constantTimeEqual(plaintext, expected);
  } catch {
    return false;
  }
}

export function getPaytmPosConfigStatus(env = {}) {
  const mid = String(env.PAYTM_POS_MID || "").trim();
  const tid = String(env.PAYTM_POS_TID || "").trim();
  const channelId = String(env.PAYTM_POS_CHANNEL_ID || "").trim();
  const merchantKey = String(env.PAYTM_POS_MERCHANT_KEY || "");
  const requestedEnvironment = String(env.PAYTM_POS_ENV || "staging").trim().toLowerCase();
  const supportedEnvironment = requestedEnvironment === "staging" || requestedEnvironment === "production";
  const configured = supportedEnvironment
    && mid.length > 0
    && mid.length <= 20
    && /^[A-Za-z0-9]{8}$/.test(tid)
    && channelId.length > 0
    && channelId.length <= 32
    && encoder.encode(merchantKey).length === 16;
  const enabledFlag = env.PAYTM_POS_ENABLED === "true";

  return {
    enabled: enabledFlag && configured,
    configured,
    ledgerEnabled: env.PAYTM_POS_LEDGER_ENABLED === "true" || enabledFlag,
    environment: requestedEnvironment === "production" ? "production" : "staging"
  };
}

export function getPaytmBaseUrl(environment) {
  return environment === "production"
    ? "https://securegw-edc.paytmpayments.in"
    : "https://securegw-stage.paytmpayments.in";
}

export function getPaytmConfig(env = {}) {
  const status = getPaytmPosConfigStatus(env);
  if (!status.configured) {
    throw new Error("Paytm POS credentials are incomplete or invalid.");
  }
  return {
    mid: String(env.PAYTM_POS_MID).trim(),
    tid: String(env.PAYTM_POS_TID).trim(),
    channelId: String(env.PAYTM_POS_CHANNEL_ID).trim(),
    merchantKey: String(env.PAYTM_POS_MERCHANT_KEY),
    version: String(env.PAYTM_POS_VERSION || "3.1").trim(),
    environment: status.environment,
    baseUrl: getPaytmBaseUrl(status.environment)
  };
}

export function paytmDateTime(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return values.year + "-" + values.month + "-" + values.day + " "
    + values.hour + ":" + values.minute + ":" + values.second;
}

export function toPaytmPaise(amount) {
  const value = Number(amount);
  if (!Number.isFinite(value) || value <= 0) throw new Error("Paytm POS amount must be positive.");
  const paise = Math.round((value + Number.EPSILON) * 100);
  if (!Number.isSafeInteger(paise) || paise <= 0 || String(paise).length > 12) {
    throw new Error("Paytm POS amount is outside the supported 12-digit paise range.");
  }
  return String(paise);
}

export async function buildPaytmRequest(body, config, requestTimeStamp = paytmDateTime()) {
  const checksum = await generatePaytmChecksum(body, config.merchantKey);
  return {
    head: {
      requestTimeStamp,
      channelId: config.channelId,
      checksum,
      version: config.version
    },
    body
  };
}

export async function callPaytmPos(config, path, body) {
  const payload = await buildPaytmRequest(body, config);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort("Paytm POS request timed out"), 15000);
  let response;
  try {
    response = await fetch(config.baseUrl + path, {
      method: "POST",
      headers: { "content-type": "application/json", "accept": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
  } finally {
    clearTimeout(timeout);
  }
  const text = await response.text();
  let result;
  try {
    result = text ? JSON.parse(text) : {};
  } catch {
    throw new Error("Paytm POS returned an unreadable response.");
  }
  if (!response.ok) {
    throw new Error("Paytm POS API returned HTTP " + response.status + ".");
  }
  if (result?.head?.checksum && result?.body) {
    const verified = await verifyPaytmChecksum(result.body, config.merchantKey, result.head.checksum);
    if (!verified) throw new Error("Paytm POS response checksum verification failed.");
  }
  return result;
}

export function classifyPaytmResponse(payload) {
  const info = payload?.body?.resultInfo || payload?.resultInfo || payload?.body?.resultinfo || {};
  const status = String(info.resultStatus || "").trim().toUpperCase();
  const codeId = String(info.resultCodeId || "").trim().toUpperCase();
  const code = String(info.resultCode || "").trim().toUpperCase();

  if (status === "S" || status === "SUCCESS" || codeId === "0000" || code === "SUCCESS") return "success";
  if (status === "F" || status === "FAILED" || status === "FAIL" || code === "FAIL" || code === "FAILED"
      || [
        "0002", "0007", "0011", "0012", "0022", "0029", "0090", "0180",
        "0182", "0233", "0330", "0333", "0404", "0902", "1809", "1810",
        "1813", "1814", "1815", "1825", "9001"
      ].includes(codeId)) return "failed";
  if (status === "U" || status === "PENDING" || ["0010", "0030"].includes(codeId)) return "pending";
  if (status === "A" || status === "ACCEPTED" || status === "ACCEPTED_SUCCESS" || codeId === "0009") return "accepted";
  return "unknown";
}

