import { isSupabaseConfigured, requireSupabase, supabaseAdminEmail } from "./lib/supabaseClient";

const VALID_STATUSES = new Set(["received", "picked_up", "processing", "ready", "out_for_delivery", "delivered", "cancelled"]);

function queryString(params = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") query.set(key, String(value));
  });
  return query.toString();
}

async function apiRequest(path, options = {}) {
  if (!isSupabaseConfigured) throw new Error("Cloud billing is not configured. Set the Supabase URL and publishable key.");
  const client = requireSupabase();
  const sessionResult = await client.auth.getSession();
  if (sessionResult.error) throw sessionResult.error;
  const token = sessionResult.data.session?.access_token;
  if (!token) throw new Error("Sign in to access the billing system.");

  const headers = new Headers(options.headers || {});
  headers.set("Authorization", "Bearer " + token);
  if (options.body !== undefined) headers.set("Content-Type", "application/json");
  if (options.idempotencyKey) headers.set("Idempotency-Key", options.idempotencyKey);

  const response = await fetch("/api/" + path.replace(/^\/+/, ""), {
    method: options.method || "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    cache: "no-store"
  });
  const responseText = await response.text();
  let payload = null;
  if (responseText) {
    try { payload = JSON.parse(responseText); } catch { payload = { error: responseText }; }
  }
  if (!response.ok) throw new Error(payload?.error || payload?.message || "The billing request failed.");
  return payload;
}

function createKey() {
  return globalThis.crypto?.randomUUID?.() || (String(Date.now()) + "-" + Math.random().toString(36).slice(2));
}

function pendingKey(storageKey) {
  try {
    const existing = globalThis.sessionStorage?.getItem(storageKey);
    if (existing) return existing;
    const next = createKey();
    globalThis.sessionStorage?.setItem(storageKey, next);
    return next;
  } catch {
    return createKey();
  }
}

function clearPendingKey(storageKey) {
  try { globalThis.sessionStorage?.removeItem(storageKey); } catch { /* Storage may be disabled. */ }
}

function requireId(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("Invalid record ID.");
  return id;
}

export async function getAuthStatus() {
  if (!isSupabaseConfigured) return { configured: false, authenticated: false, uses_default_password: false };
  const result = await requireSupabase().auth.getSession();
  if (result.error) throw result.error;
  if (!result.data.session) return { configured: true, authenticated: false, uses_default_password: false };
  try {
    const profile = await apiRequest("me");
    return { configured: true, authenticated: true, role: profile.role, profile, uses_default_password: false };
  } catch (error) {
    if (String(error.message).includes("not registered") || String(error.message).includes("not an active")) {
      return { configured: true, authenticated: false, unauthorized: true, error: error.message, uses_default_password: false };
    }
    throw error;
  }
}

export async function loginAdmin(emailOrPassword, passwordValue) {
  if (!isSupabaseConfigured) throw new Error("Supabase authentication is not configured.");
  const email = passwordValue === undefined ? supabaseAdminEmail : String(emailOrPassword || "").trim();
  const password = passwordValue === undefined ? emailOrPassword : passwordValue;
  if (!email) throw new Error("Enter the staff email address.");
  const result = await requireSupabase().auth.signInWithPassword({ email, password });
  if (result.error) {
    if (result.error.code === "email_provider_disabled" || result.error.message.toLowerCase().includes("email logins are disabled")) {
      throw new Error("Email/password sign-in is disabled in Supabase. Enable the Email provider in Authentication > Sign In / Providers.");
    }
    throw result.error;
  }
  const status = await getAuthStatus();
  if (!status.authenticated) {
    await requireSupabase().auth.signOut();
    throw new Error(status.error || "This account is not registered as an active Wash Nest staff member.");
  }
  return status;
}

export async function logoutAdmin() {
  if (isSupabaseConfigured) {
    const result = await requireSupabase().auth.signOut();
    if (result.error) throw result.error;
  }
  return { configured: isSupabaseConfigured, authenticated: false };
}

export async function changeAdminPassword(currentPassword, newPassword) {
  if (!newPassword || newPassword.length < 10) throw new Error("Use at least 10 characters.");
  const session = await requireSupabase().auth.getSession();
  if (session.error) throw session.error;
  if (!session.data.session) throw new Error("Sign in first.");
  const result = await requireSupabase().auth.updateUser({ password: newPassword });
  if (result.error) throw result.error;
}

export async function createCustomer(body) {
  return apiRequest("customers", { method: "POST", body });
}
export async function getCustomers(params = {}) {
  return apiRequest("customers?" + queryString({ ...params, limit: params.limit || 200 }));
}
export async function lookupCustomer(phone) {
  return (await apiRequest("customers/lookup?" + queryString({ phone }))) || null;
}
export async function getCustomer(id) {
  return apiRequest("customers/" + requireId(id));
}
export async function updateCustomer(id, body) {
  return apiRequest("customers/" + requireId(id), { method: "PATCH", body });
}
export async function getCustomerOrders(id) {
  return apiRequest("customers/" + requireId(id) + "/orders");
}

export async function createOrder(body) {
  const storageKey = "washnest.pending.bill." + String(body.token_number || "untokened");
  const key = pendingKey(storageKey);
  const result = await apiRequest("bills", { method: "POST", body, idempotencyKey: key });
  clearPendingKey(storageKey);
  return result;
}
export async function getOrders(params = {}) {
  return apiRequest("orders?" + queryString({ ...params, limit: params.limit || 200 }));
}
export async function getOrder(id) {
  return apiRequest("orders/" + requireId(id));
}
export async function deleteOrder(id) {
  return apiRequest("orders/" + requireId(id), { method: "DELETE" });
}
export async function updateOrderStatus(id, body) {
  if (!VALID_STATUSES.has(body.status)) throw new Error("Invalid order status.");
  return apiRequest("orders/" + requireId(id) + "/status", { method: "PATCH", body });
}
export async function getRoundedWeight(kg) {
  const raw = Number(kg);
  if (!Number.isFinite(raw) || raw <= 0) throw new Error("Enter a valid weight.");
  const lower = Math.floor(raw * 2) / 2;
  const overshoot = Math.round((raw - lower) * 1000) / 1000;
  return { raw, rounded: Math.max(overshoot <= 0.1 ? lower : lower + 0.5, 0.5) };
}
export async function recordPayment(orderId, body) {
  const signature = [body.amount, body.mode, body.reference || ""].join("|");
  const storageKey = "washnest.pending.payment." + requireId(orderId) + "." + signature;
  const key = pendingKey(storageKey);
  const result = await apiRequest("orders/" + requireId(orderId) + "/payments", {
    method: "POST", body, idempotencyKey: key
  });
  clearPendingKey(storageKey);
  return result;
}

export async function getPaytmPosConfig() {
  return apiRequest("paytm/config");
}

export async function startPaytmPosPayment(orderId, amount) {
  const id = requireId(orderId);
  const normalizedAmount = Number(amount);
  if (!Number.isFinite(normalizedAmount) || normalizedAmount <= 0) {
    throw new Error("Enter a valid Paytm POS amount.");
  }
  const signature = normalizedAmount.toFixed(2);
  const storageKey = "washnest.pending.paytm-pos." + id + "." + signature;
  const key = pendingKey(storageKey);
  const result = await apiRequest("orders/" + id + "/paytm", {
    method: "POST",
    body: { amount: normalizedAmount },
    idempotencyKey: key
  });
  clearPendingKey(storageKey);
  return result;
}

export async function checkPaytmPosStatus(orderId, transactionId) {
  return apiRequest("orders/" + requireId(orderId) + "/paytm/" + requireId(transactionId) + "/status", {
    method: "POST",
    body: {}
  });
}

export async function voidPaytmPosPayment(orderId, transactionId) {
  return apiRequest("orders/" + requireId(orderId) + "/paytm/" + requireId(transactionId) + "/void", {
    method: "POST",
    body: {}
  });
}

export async function getPriceList(params = {}) {
  return apiRequest("prices?" + queryString(params));
}
export async function createPrice(body) {
  return apiRequest("prices", { method: "POST", body });
}
export async function updatePrice(id, body) {
  return apiRequest("prices/" + requireId(id), { method: "PATCH", body });
}
export async function deletePrice(id) {
  return apiRequest("prices/" + requireId(id), { method: "DELETE" });
}

export async function createExpense(body) {
  return apiRequest("expenses", { method: "POST", body });
}
export async function getExpenses(params = {}) {
  return apiRequest("expenses?" + queryString({ ...params, limit: params.limit || 200 }));
}
export async function deleteExpense(id) {
  return apiRequest("expenses/" + requireId(id), { method: "DELETE" });
}

export async function getDashboard() {
  return apiRequest("dashboard");
}
export async function getDailyReport(date = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date())) {
  return apiRequest("reports/daily?" + queryString({ date }));
}
export async function getSettings() {
  return apiRequest("settings");
}
export async function updateSetting(key, value) {
  return apiRequest("settings/" + encodeURIComponent(key), { method: "PUT", body: { value: String(value) } });
}

export async function exportBackup() {
  return apiRequest("admin/backup");
}
export async function importBackup(backup) {
  let parsed = backup;
  if (typeof parsed === "string") {
    try { parsed = JSON.parse(parsed); } catch { throw new Error("The selected backup is not valid JSON."); }
  }
  return apiRequest("admin/backup", { method: "POST", body: { backup: parsed } });
}
export async function getDataCounts() {
  return apiRequest("admin/data-counts");
}
export async function exportArchivedOrders(untilDate) {
  return apiRequest("admin/archive?" + queryString({ until: untilDate }));
}
export async function deleteArchivedOrders(untilDate) {
  const result = await apiRequest("admin/archive?" + queryString({ until: untilDate }), { method: "DELETE" });
  return Number(result.deleted || 0);
}
