import { createClient } from "npm:@supabase/supabase-js@2";
import PaytmChecksum from "npm:paytmchecksum@1.5.1";

export const corsHeaders = {
  "Access-Control-Allow-Origin": Deno.env.get("PAYTM_POS_ALLOWED_ORIGIN") || "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

export function getServiceClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("Supabase service environment is not configured");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function requireUser(req: Request) {
  const authorization = req.headers.get("Authorization") || "";
  const token = authorization.replace(/^Bearer\s+/i, "");
  if (!token) throw new Error("Authentication required");
  const { data, error } = await getServiceClient().auth.getUser(token);
  if (error || !data.user) throw new Error("A valid signed-in staff session is required");
  return data.user;
}

export function paytmConfig() {
  const mid = Deno.env.get("PAYTM_MID");
  const tid = Deno.env.get("PAYTM_TID");
  const channelId = Deno.env.get("PAYTM_CHANNEL_ID");
  const merchantKey = Deno.env.get("PAYTM_MERCHANT_KEY");
  const environment = (Deno.env.get("PAYTM_ENV") || "staging").toLowerCase();
  if (!mid || !tid || !channelId || !merchantKey) {
    throw new Error("Paytm POS secrets are incomplete. Configure MID, TID, channel ID and merchant key.");
  }
  if (!["staging", "production"].includes(environment)) {
    throw new Error("PAYTM_ENV must be staging or production");
  }
  const defaultBase = environment === "production"
    ? "https://securegw.paytm.in"
    : "https://securegw-stage.paytm.in";
  return {
    mid,
    tid,
    channelId,
    merchantKey,
    baseUrl: (Deno.env.get("PAYTM_BASE_URL") || defaultBase).replace(/\/$/, ""),
  };
}

export function paytmDateTime(date = new Date()) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(date).replace("T", " ");
}

export function makeMerchantTransactionId() {
  return `WN${crypto.randomUUID().replace(/-/g, "").slice(0, 30)}`;
}

export async function paytmPost(path: string, body: Record<string, unknown>) {
  const config = paytmConfig();
  const requestTimeStamp = paytmDateTime();
  const checksum = await PaytmChecksum.generateSignature(JSON.stringify(body), config.merchantKey);
  const response = await fetch(`${config.baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      head: { requestTimeStamp, channelId: config.channelId, checksum, version: "3.1" },
      body,
    }),
  });
  const payload = await response.json();
  if (!response.ok) {
    throw new Error(`Paytm API returned HTTP ${response.status}: ${JSON.stringify(payload).slice(0, 500)}`);
  }
  return payload;
}

export async function verifyPaytmResponse(payload: any, merchantKey: string) {
  const signature = payload?.head?.signature || payload?.head?.checksum;
  if (!signature || !payload?.body) return false;
  return await PaytmChecksum.verifySignature(JSON.stringify(payload.body), merchantKey, signature);
}

export function amountInPaise(value: unknown) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("Enter a valid positive payment amount");
  const paise = Math.round((amount + Number.EPSILON) * 100);
  if (Math.abs(paise / 100 - amount) > 0.001) throw new Error("Payment amount can have at most two decimal places");
  return paise;
}

export function isCorsPreflight(req: Request) {
  return req.method === "OPTIONS";
}
