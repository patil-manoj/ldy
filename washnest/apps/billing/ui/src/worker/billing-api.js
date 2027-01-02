import { isMissingPaymentsStatusColumn } from "./postgrest-errors.js";
import {
  callPaytmPos,
  classifyPaytmResponse,
  getPaytmConfig,
  getPaytmPosConfigStatus,
  paytmDateTime,
  toPaytmPaise
} from "./paytm-pos.js";

const API_PREFIX = "/api/";
const PAGE_SIZE = 1000;
const SETTINGS_KEYS = new Set([
  "shop_name", "shop_phone", "shop_address", "gst_number", "gst_enabled",
  "gst_rate", "express_multiplier", "default_delivery_charge",
  "next_order_number", "financial_year"
]);
const STATUSES = new Set([
  "received", "picked_up", "processing", "ready",
  "out_for_delivery", "delivered", "cancelled"
]);
const PAYMENT_MODES = new Set(["cash", "upi", "card", "bank_transfer", "other"]);
const EXPENSE_CATEGORIES = new Set([
  "detergent", "rent", "salary", "electricity", "water",
  "packaging", "transport", "maintenance", "equipment", "other"
]);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

function getEnv(env) {
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new HttpError(503, "Billing backend is not configured. Add the required Cloudflare secrets.");
  }
  return env;
}

async function dbRequest(env, table, options) {
  const cfg = getEnv(env);
  const opts = options || {};
  const url = new URL(cfg.SUPABASE_URL.replace(/\/$/, "") + "/rest/v1/" + table);
  Object.entries(opts.query || {}).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
  });
  const serviceKey = cfg.SUPABASE_SERVICE_ROLE_KEY;
  const headers = {
    apikey: serviceKey,
    Accept: "application/json"
  };
  // New sb_secret keys are API keys, not JWTs: send them only as apikey.
  // Legacy service_role keys are JWTs and may also be used as Bearer tokens.
  if (!serviceKey.startsWith("sb_secret_")) {
    headers.Authorization = "Bearer " + serviceKey;
  }
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.prefer) headers.Prefer = opts.prefer;
  if (opts.range) {
    headers["Range-Unit"] = "items";
    headers.Range = opts.range;
  }
  const response = await fetch(url.toString(), {
    method: opts.method || "GET",
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body)
  });
  const text = await response.text();
  let payload = null;
  if (text) {
    try { payload = JSON.parse(text); } catch { payload = { message: text }; }
  }
  if (!response.ok) {
    const message = payload && (payload.message || payload.error_description || payload.error);
    const error = new HttpError(
      response.status >= 400 && response.status < 500 ? response.status : 500,
      message || "Database request failed."
    );
    error.code = payload?.code || null;
    error.details = payload?.details || null;
    error.hint = payload?.hint || null;
    throw error;
  }
  return { data: payload, headers: response.headers };
}

async function rows(env, table, query) {
  const result = await dbRequest(env, table, { query: Object.assign({ select: "*" }, query || {}) });
  return Array.isArray(result.data) ? result.data : [];
}

async function insertRow(env, table, value) {
  const result = await dbRequest(env, table, {
    method: "POST", query: { select: "*" }, body: value, prefer: "return=representation"
  });
  return Array.isArray(result.data) ? result.data[0] : result.data;
}

async function patchRow(env, table, id, value) {
  const result = await dbRequest(env, table, {
    method: "PATCH",
    query: { id: "eq." + id, select: "*" },
    body: value,
    prefer: "return=representation"
  });
  return Array.isArray(result.data) ? result.data[0] : result.data;
}

async function rpc(env, name, args) {
  const result = await dbRequest(env, "rpc/" + name, { method: "POST", body: args });
  return result.data;
}

async function allRows(env, table, query) {
  const output = [];
  let offset = 0;
  for (;;) {
    const page = await rows(env, table, Object.assign({}, query || {}, {
      limit: PAGE_SIZE, offset: offset
    }));
    output.push(...page);
    if (page.length < PAGE_SIZE) return output;
    offset += PAGE_SIZE;
  }
}

async function exactCount(env, table, query) {
  const cfg = getEnv(env);
  const url = new URL(cfg.SUPABASE_URL.replace(/\/$/, "") + "/rest/v1/" + table);
  Object.entries(Object.assign({ select: "id" }, query || {})).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
  });
  const serviceKey = cfg.SUPABASE_SERVICE_ROLE_KEY;
  const headers = { apikey: serviceKey, Prefer: "count=exact" };
  if (!serviceKey.startsWith("sb_secret_")) {
    headers.Authorization = "Bearer " + serviceKey;
  }
  const response = await fetch(url.toString(), { method: "HEAD", headers });
  if (!response.ok) throw new HttpError(500, "Could not count billing records.");
  const range = response.headers.get("content-range") || "";
  const total = range.split("/").pop();
  return total === "*" ? 0 : Number(total || 0);
}

async function authenticate(request, env) {
  getEnv(env);
  const header = request.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) throw new HttpError(401, "Sign in to access the billing system.");
  const authResponse = await fetch(env.SUPABASE_URL.replace(/\/$/, "") + "/auth/v1/user", {
    headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: "Bearer " + token }
  });
  if (!authResponse.ok) throw new HttpError(401, "Your session is invalid or has expired. Sign in again.");
  const user = await authResponse.json();
  const profiles = await rows(env, "staff_users", {
    select: "id,auth_user_id,display_name,role,is_active",
    auth_user_id: "eq." + user.id,
    is_active: "eq.true",
    limit: 1
  });
  if (!profiles.length) throw new HttpError(403, "This account is not registered as an active Wash Nest staff member.");
  return { user: user, staff: profiles[0] };
}

function requireRole(context, allowed) {
  const role = context.staff.role;
  if (!allowed.includes(role)) throw new HttpError(403, "You do not have permission to perform this action.");
}

async function bodyJson(request) {
  try { return await request.json(); } catch { throw new HttpError(400, "Request body must be valid JSON."); }
}

function positiveId(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, "Invalid record ID.");
  return id;
}

function cleanSearch(value) {
  return String(value || "").trim().replace(/[^a-zA-Z0-9 +._-]/g, "").slice(0, 80);
}

function pageParams(url) {
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") || 50)));
  const offset = Math.max(0, Number(url.searchParams.get("offset") || 0));
  return { limit: Number.isFinite(limit) ? limit : 50, offset: Number.isFinite(offset) ? offset : 0 };
}

function indiaDate(date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit"
  }).format(date || new Date());
}

function indiaDateWindow(date) {
  const start = new Date(date + "T00:00:00+05:30");
  const end = new Date(start.getTime() + 86400000);
  return { start: start.toISOString(), end: end.toISOString() };
}

function money(value) {
  return Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
}

function requirePaytmConfig(env) {
  try {
    return getPaytmConfig(env);
  } catch (error) {
    throw new HttpError(503, error.message || "Paytm POS is not configured.");
  }
}

function publicPaytmTransaction(transaction) {
  if (!transaction) return null;
  return {
    id: transaction.id,
    order_id: transaction.order_id,
    payment_id: transaction.payment_id,
    merchant_transaction_id: transaction.merchant_transaction_id,
    merchant_reference_no: transaction.merchant_reference_no,
    transaction_datetime: transaction.transaction_datetime,
    amount: transaction.amount,
    status: transaction.status,
    paytm_result_status: transaction.paytm_result_status,
    paytm_result_code: transaction.paytm_result_code,
    paytm_message: transaction.paytm_message,
    status_checked_at: transaction.status_checked_at,
    void_requested_at: transaction.void_requested_at,
    completed_at: transaction.completed_at,
    voided_at: transaction.voided_at,
    created_at: transaction.created_at,
    updated_at: transaction.updated_at,
    status_check_error: transaction.status_check_error,
    status_check_pending: transaction.status_check_pending
  };
}

async function assertNoUnresolvedPaytmTransaction(env, orderId) {
  if (!getPaytmPosConfigStatus(env).ledgerEnabled) return;
  const pending = await rows(env, "paytm_pos_transactions", {
    order_id: "eq." + positiveId(orderId),
    status: "in.(initiating,accepted,pending,unknown,void_pending)",
    limit: 1
  });
  if (pending.length) {
    throw new HttpError(409, "This bill has an unresolved Paytm POS transaction. Check the terminal status before using another payment method or changing the bill.");
  }
}

async function paytmTransactionForOrder(env, orderId, transactionId) {
  const found = await rows(env, "paytm_pos_transactions", {
    id: "eq." + positiveId(transactionId),
    order_id: "eq." + positiveId(orderId),
    limit: 1
  });
  if (!found.length) throw new HttpError(404, "Paytm POS transaction not found for this bill.");
  return found[0];
}

async function expandedOrders(env, orderRows) {
  if (!orderRows.length) return [];
  const chunks = [];
  for (let index = 0; index < orderRows.length; index += 400) chunks.push(orderRows.slice(index, index + 400));
  const results = [];
  for (const chunk of chunks) {
    const ids = chunk.map((order) => order.id);
    const inFilter = "in.(" + ids.join(",") + ")";
    const [items, payments, history, posTransactions] = await Promise.all([
      allRows(env, "order_items", { order_id: inFilter, order: "id.asc" }),
      allRows(env, "payments", { order_id: inFilter, order: "received_at.asc" }),
      allRows(env, "order_status_history", { order_id: inFilter, order: "changed_at.asc" }),
      getPaytmPosConfigStatus(env).ledgerEnabled
        ? allRows(env, "paytm_pos_transactions", { order_id: inFilter, order: "created_at.desc" })
        : Promise.resolve([])
    ]);
    const grouped = (list) => {
      const map = new Map();
      list.forEach((item) => {
        const key = String(item.order_id);
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(item);
      });
      return map;
    };
    const itemMap = grouped(items);
    const paymentMap = grouped(payments);
    const historyMap = grouped(history);
    const posTransactionMap = grouped(posTransactions);
    const voidedPaymentIds = new Set(posTransactions
      .filter((transaction) => transaction.status === "voided" && transaction.payment_id)
      .map((transaction) => String(transaction.payment_id)));
    results.push(...chunk.map((order) => {
      const customer = order.customers || order.customer || null;
      const result = Object.assign({}, order, {
        customer: customer ? {
          id: customer.id, name: customer.name, phone: customer.phone,
          area: customer.area, total_orders: customer.total_orders
        } : null,
        items: itemMap.get(String(order.id)) || [],
        payments: (paymentMap.get(String(order.id)) || []).map((payment) => ({
          ...payment,
          status: voidedPaymentIds.has(String(payment.id)) ? "voided" : (payment.status || "captured")
        })),
        status_history: historyMap.get(String(order.id)) || [],
        paytm_pos_transactions: (posTransactionMap.get(String(order.id)) || []).map(publicPaytmTransaction)
      });
      delete result.customers;
      return result;
    }));
  }
  return results;
}

async function getOrder(env, id) {
  const found = await rows(env, "orders", {
    id: "eq." + positiveId(id),
    select: "*,customers(id,name,phone,area,total_orders)",
    limit: 1
  });
  if (!found.length) throw new HttpError(404, "Bill not found.");
  return (await expandedOrders(env, found))[0];
}

async function getOrders(env, url) {
  const params = pageParams(url);
  const filters = {};
  const status = url.searchParams.get("status");
  const paymentStatus = url.searchParams.get("payment_status");
  const source = url.searchParams.get("source");
  const customerId = url.searchParams.get("customer_id");
  const dateFrom = url.searchParams.get("date_from");
  const dateTo = url.searchParams.get("date_to");
  const isExpress = url.searchParams.get("is_express");
  if (status) filters.status = "eq." + status;
  if (paymentStatus) filters.payment_status = "eq." + paymentStatus;
  if (source) filters.source = "eq." + source;
  if (customerId) filters.customer_id = "eq." + positiveId(customerId);
  if (dateFrom && dateTo) filters.and = "(order_date.gte." + dateFrom + ",order_date.lte." + dateTo + ")";
  else if (dateFrom) filters.order_date = "gte." + dateFrom;
  else if (dateTo) filters.order_date = "lte." + dateTo;
  if (isExpress !== null && isExpress !== "") filters.is_express = "eq." + (isExpress === "true");
  const search = cleanSearch(url.searchParams.get("search"));
  let results = [];
  if (search) {
    const base = Object.assign({}, filters, {
      select: "*,customers(id,name,phone,area,total_orders)",
      order: "created_at.desc"
    });
    const [billMatches, customerMatches] = await Promise.all([
      rows(env, "orders", Object.assign({}, base, {
        or: "(order_number.ilike.*" + search + "*,token_number.ilike.*" + search + "*)"
      })),
      rows(env, "customers", {
        select: "id",
        or: "(name.ilike.*" + search + "*,phone.ilike.*" + search + "*,area.ilike.*" + search + "*)",
        limit: 100
      })
    ]);
    let customerOrders = [];
    if (customerMatches.length) {
      customerOrders = await rows(env, "orders", Object.assign({}, base, {
        customer_id: "in.(" + customerMatches.map((customer) => customer.id).join(",") + ")"
      }));
    }
    const unique = new Map();
    billMatches.concat(customerOrders).forEach((order) => unique.set(String(order.id), order));
    results = Array.from(unique.values()).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    results = results.slice(params.offset, params.offset + params.limit);
  } else {
    results = await rows(env, "orders", Object.assign({}, filters, {
      select: "*,customers(id,name,phone,area,total_orders)",
      order: "created_at.desc",
      limit: params.limit,
      offset: params.offset
    }));
  }
  return expandedOrders(env, results);
}

async function getCustomerOrders(env, id) {
  const customerId = positiveId(id);
  const found = await rows(env, "orders", {
    customer_id: "eq." + customerId,
    select: "*,customers(id,name,phone,area,total_orders)",
    order: "created_at.desc",
    limit: 200
  });
  return expandedOrders(env, found);
}

async function getCustomers(env, url) {
  const params = pageParams(url);
  const query = {
    select: "*",
    order: "created_at.desc",
    limit: params.limit,
    offset: params.offset
  };
  const search = cleanSearch(url.searchParams.get("search"));
  if (url.searchParams.get("customer_type")) query.customer_type = "eq." + url.searchParams.get("customer_type");
  if (url.searchParams.get("is_active") !== null && url.searchParams.get("is_active") !== "") {
    query.is_active = "eq." + (url.searchParams.get("is_active") === "true");
  }
  if (search) query.or = "(name.ilike.*" + search + "*,phone.ilike.*" + search + "*,area.ilike.*" + search + "*)";
  return rows(env, "customers", query);
}

async function getExpenses(env, url) {
  const params = pageParams(url);
  const query = { select: "*", order: "date.desc,created_at.desc", limit: params.limit, offset: params.offset };
  const from = url.searchParams.get("date_from");
  const to = url.searchParams.get("date_to");
  const category = url.searchParams.get("category");
  if (from && to) query.and = "(date.gte." + from + ",date.lte." + to + ")";
  else if (from) query.date = "gte." + from;
  else if (to) query.date = "lte." + to;
  if (category) query.category = "eq." + category;
  return rows(env, "expenses", query);
}

async function getBackup(env) {
  const [customers, orderRows, prices, expenses, settings] = await Promise.all([
    allRows(env, "customers", { order: "id.asc" }),
    allRows(env, "orders", { select: "*,customers(id,name,phone,area,total_orders)", order: "id.asc" }),
    allRows(env, "prices", { order: "id.asc" }),
    allRows(env, "expenses", { order: "id.asc" }),
    allRows(env, "settings", { order: "key.asc" })
  ]);
  const orders = await expandedOrders(env, orderRows);
  return {
    format: "washnest-browser-backup",
    version: 1,
    exported_at: new Date().toISOString(),
    data: { customers: customers, orders: orders, prices: prices, expenses: expenses, settings: settings }
  };
}

async function audit(env, actorId, action, entityType, entityId, details) {
  try {
    await insertRow(env, "audit_logs", {
      actor_user_id: actorId,
      action: action,
      entity_type: entityType,
      entity_id: entityId === undefined || entityId === null ? null : String(entityId),
      details: details || {}
    });
  } catch (error) {
    console.error("Audit log write failed", action, error);
  }
}

async function capturedPayments(env, window) {
  const query = {
    received_at: "gte." + window.start,
    and: "(received_at.lt." + window.end + ")"
  };
  try {
    return await allRows(env, "payments", Object.assign({}, query, {
      status: "eq.captured"
    }));
  } catch (error) {
    if (!isMissingPaymentsStatusColumn(error)) throw error;

    // Older installations may not yet have the payment-status migration.
    // Until the column exists, every stored payment is treated as captured.
    return allRows(env, "payments", query);
  }
}

async function dashboard(env) {
  const date = indiaDate(new Date());
  const window = indiaDateWindow(date);
  const [todayOrders, recentOrders, todayPayments, customersCount, outstandingRows,
    receivedCount, readyCount, processingCount] = await Promise.all([
    rows(env, "orders", { order_date: "eq." + date, select: "*" }),
    rows(env, "orders", { select: "*,customers(id,name,phone,area,total_orders)", order: "created_at.desc", limit: 30 }),
    capturedPayments(env, window),
    exactCount(env, "customers", {}),
    allRows(env, "orders", { select: "amount_due", status: "neq.cancelled", payment_status: "in.(unpaid,partial)" }),
    exactCount(env, "orders", { status: "eq.received" }),
    exactCount(env, "orders", { status: "eq.ready" }),
    exactCount(env, "orders", { status: "eq.processing" })
  ]);
  const orderIds = todayOrders.map((order) => order.id);
  const payments = todayPayments;
  return {
    recent_orders: await expandedOrders(env, recentOrders),
    total_orders_today: todayOrders.length,
    revenue_today: money(todayOrders.reduce((sum, order) => sum + Number(order.total_amount || 0), 0)),
    collected_today: money(payments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0)),
    pending_pickups: receivedCount,
    pending_deliveries: readyCount,
    in_progress: processingCount,
    express_orders: todayOrders.filter((order) => order.is_express).length,
    total_customers: customersCount,
    outstanding_total: money(outstandingRows.reduce((sum, order) => sum + Number(order.amount_due || 0), 0)),
    today_order_ids: orderIds
  };
}

async function dailyReport(env, date) {
  const window = indiaDateWindow(date);
  const [orders, payments, expenses] = await Promise.all([
    rows(env, "orders", { order_date: "eq." + date, select: "*" }),
    capturedPayments(env, window),
    rows(env, "expenses", { date: "eq." + date, select: "*" })
  ]);
  const dayPayments = payments;
  const totalRevenue = money(orders.reduce((sum, order) => sum + Number(order.total_amount || 0), 0));
  const collected = money(dayPayments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0));
  const expensesTotal = money(expenses.reduce((sum, expense) => sum + Number(expense.amount || 0), 0));
  const statusCounts = {};
  orders.forEach((order) => { statusCounts[order.status] = (statusCounts[order.status] || 0) + 1; });
  return {
    date: date,
    total_orders: orders.length,
    walkin_orders: orders.filter((order) => order.source === "walkin").length,
    whatsapp_orders: orders.filter((order) => order.source === "whatsapp").length,
    phone_orders: orders.filter((order) => order.source === "phone").length,
    total_revenue: totalRevenue,
    collected_revenue: collected,
    pending_revenue: money(totalRevenue - collected),
    cash_collected: money(dayPayments.filter((payment) => payment.mode === "cash").reduce((sum, payment) => sum + Number(payment.amount || 0), 0)),
    upi_collected: money(dayPayments.filter((payment) => payment.mode === "upi").reduce((sum, payment) => sum + Number(payment.amount || 0), 0)),
    card_collected: money(dayPayments.filter((payment) => payment.mode === "card").reduce((sum, payment) => sum + Number(payment.amount || 0), 0)),
    expenses_total: expensesTotal,
    net_revenue: money(collected - expensesTotal),
    orders_by_status: statusCounts
  };
}

async function archiveOrders(env, until) {
  const query = { status: "eq.delivered", payment_status: "eq.paid", amount_due: "eq.0", select: "*,customers(id,name,phone,area,total_orders)", order: "created_at.asc" };
  if (until) query.order_date = "lte." + until;
  const found = await allRows(env, "orders", query);
  return expandedOrders(env, found);
}

async function handleApi(request, env, user, staff) {
  const url = new URL(request.url);
  const path = url.pathname.slice(API_PREFIX.length).split("/").filter(Boolean).map(decodeURIComponent);
  const method = request.method.toUpperCase();
  const actor = user.id;

  if (path.length === 1 && path[0] === "me" && method === "GET") {
    return json({ id: staff.id, user_id: staff.auth_user_id, display_name: staff.display_name, role: staff.role });
  }

  if (path.length === 2 && path[0] === "paytm" && path[1] === "config" && method === "GET") {
    return json(getPaytmPosConfigStatus(env));
  }

  if (path[0] === "customers") {
    if (path.length === 1 && method === "GET") {
      requireRole({ staff: staff }, ["owner", "manager", "cashier"]);
      return json(await getCustomers(env, url));
    }
    if (path.length === 1 && method === "POST") {
      requireRole({ staff: staff }, ["owner", "manager", "cashier"]);
      const body = await bodyJson(request);
      const name = String(body.name || "").trim();
      const phone = String(body.phone || "").replace(/\D/g, "");
      if (!name || phone.length !== 10) throw new HttpError(400, "Enter a customer name and a valid 10-digit phone number.");
      const now = new Date().toISOString();
      const allowedCustomer = {
        name: name,
        phone: phone,
        alt_phone: body.alt_phone || null,
        address: body.address || null,
        landmark: body.landmark || null,
        floor_apt: body.floor_apt || null,
        area: body.area || null,
        pincode: body.pincode || null,
        latitude: body.latitude == null ? null : Number(body.latitude),
        longitude: body.longitude == null ? null : Number(body.longitude),
        customer_type: ["regular", "walkin", "corporate"].includes(body.customer_type) ? body.customer_type : "regular",
        delivery_notes: body.delivery_notes || null,
        credit_limit: staff.role === "owner" || staff.role === "manager" ? Math.max(0, Number(body.credit_limit || 0)) : 0,
        total_orders: 0, total_spent: 0, outstanding_balance: 0,
        is_active: true,
        created_at: now, updated_at: now
      };
      const customer = await insertRow(env, "customers", allowedCustomer);
      await audit(env, actor, "customer.created", "customer", customer.id, {});
      return json(customer, 201);
    }
    if (path.length === 2 && path[1] === "lookup" && method === "GET") {
      requireRole({ staff: staff }, ["owner", "manager", "cashier"]);
      const phone = String(url.searchParams.get("phone") || "").replace(/\D/g, "");
      const result = await rows(env, "customers", { phone: "eq." + phone, limit: 1 });
      return json(result[0] || null);
    }
    if (path.length === 2 && method === "GET") {
      requireRole({ staff: staff }, ["owner", "manager", "cashier"]);
      const found = await rows(env, "customers", { id: "eq." + positiveId(path[1]), limit: 1 });
      if (!found.length) throw new HttpError(404, "Customer not found.");
      return json(found[0]);
    }
    if (path.length === 2 && method === "PATCH") {
      requireRole({ staff: staff }, ["owner", "manager", "cashier"]);
      const id = positiveId(path[1]);
      const body = await bodyJson(request);
      if (body.phone !== undefined) {
        body.phone = String(body.phone).replace(/\D/g, "");
        if (body.phone.length !== 10) throw new HttpError(400, "Enter a valid 10-digit phone number.");
      }
      const allowedFields = ["name", "phone", "alt_phone", "address", "landmark", "floor_apt", "area", "pincode", "latitude", "longitude", "customer_type", "delivery_notes", "is_active"];
      const update = {};
      allowedFields.forEach((field) => { if (body[field] !== undefined) update[field] = body[field]; });
      if (body.credit_limit !== undefined) {
        requireRole({ staff: staff }, ["owner", "manager"]);
        update.credit_limit = Math.max(0, Number(body.credit_limit));
      }
      if (update.name !== undefined) {
        update.name = String(update.name || "").trim();
        if (!update.name) throw new HttpError(400, "Customer name is required.");
      }
      if (update.customer_type !== undefined && !["regular", "walkin", "corporate"].includes(update.customer_type)) {
        throw new HttpError(400, "Invalid customer type.");
      }
      update.updated_at = new Date().toISOString();
      const updated = await patchRow(env, "customers", id, update);
      if (!updated) throw new HttpError(404, "Customer not found.");
      await audit(env, actor, "customer.updated", "customer", id, {});
      return json(updated);
    }
    if (path.length === 3 && path[2] === "orders" && method === "GET") {
      requireRole({ staff: staff }, ["owner", "manager", "cashier"]);
      return json(await getCustomerOrders(env, path[1]));
    }
  }

  if (path[0] === "bills" && path.length === 1 && method === "POST") {
    requireRole({ staff: staff }, ["owner", "manager", "cashier"]);
    const body = await bodyJson(request);
    if (!String(body.token_number || "").trim()) throw new HttpError(400, "Token number is required.");
    if (!Array.isArray(body.items) || !body.items.length) throw new HttpError(400, "Add at least one service to the bill.");
    const idempotencyKey = request.headers.get("Idempotency-Key") || crypto.randomUUID();
    const id = await rpc(env, "create_washnest_bill", {
      p_payload: body, p_actor: actor, p_idempotency_key: idempotencyKey
    });
    return json(await getOrder(env, id), 201);
  }

  if (path[0] === "orders") {
    if (path.length === 1 && method === "GET") return json(await getOrders(env, url));
    if (path.length === 2 && method === "GET") return json(await getOrder(env, path[1]));
    if (path.length === 2 && method === "DELETE") {
      requireRole({ staff: staff }, ["owner", "manager"]);
      const id = positiveId(path[1]);
      await assertNoUnresolvedPaytmTransaction(env, id);
      await rpc(env, "delete_washnest_order", { p_order_id: id, p_actor: actor });
      return json({ success: true });
    }
    if (path.length === 3 && path[2] === "status" && method === "PATCH") {
      const body = await bodyJson(request);
      if (!STATUSES.has(body.status)) throw new HttpError(400, "Invalid order status.");
      const id = positiveId(path[1]);
      if (body.status === "cancelled") await assertNoUnresolvedPaytmTransaction(env, id);
      await rpc(env, "update_washnest_order_status", {
        p_order_id: id, p_status: body.status, p_actor: actor,
        p_changed_by: staff.display_name || null, p_notes: body.notes || null
      });
      return json(await getOrder(env, id));
    }
    if (path.length === 3 && path[2] === "payments" && method === "POST") {
      requireRole({ staff: staff }, ["owner", "manager", "cashier"]);
      const body = await bodyJson(request);
      await assertNoUnresolvedPaytmTransaction(env, path[1]);
      const amount = Number(body.amount);
      if (!Number.isFinite(amount) || amount <= 0) throw new HttpError(400, "Payment amount must be positive.");
      if (!PAYMENT_MODES.has(body.mode)) throw new HttpError(400, "Select a valid payment mode.");
      const idempotencyKey = request.headers.get("Idempotency-Key") || crypto.randomUUID();
      const paymentId = await rpc(env, "record_washnest_payment", {
        p_order_id: positiveId(path[1]), p_payload: body, p_actor: actor,
        p_idempotency_key: idempotencyKey
      });
      const payment = await rows(env, "payments", { id: "eq." + paymentId, limit: 1 });
      if (!payment.length) throw new HttpError(500, "Payment was saved but could not be read back.");
      return json(payment[0], 201);
    }

    if (path.length === 3 && path[2] === "paytm" && method === "POST") {
      requireRole({ staff: staff }, ["owner", "manager", "cashier"]);
      if (!getPaytmPosConfigStatus(env).enabled) {
        throw new HttpError(503, "New Paytm POS sales are disabled or the terminal configuration is incomplete.");
      }
      const config = requirePaytmConfig(env);
      const body = await bodyJson(request);
      const amount = Number(body.amount);
      if (!Number.isFinite(amount) || amount <= 0 || Math.abs(amount - money(amount)) > 0.000001) {
        throw new HttpError(400, "Enter a valid POS amount with up to two decimal places.");
      }
      let transactionAmount;
      try {
        transactionAmount = toPaytmPaise(amount);
      } catch (error) {
        throw new HttpError(400, error.message);
      }
      const orderId = positiveId(path[1]);
      const order = await getOrder(env, orderId);
      if (order.status === "cancelled") throw new HttpError(400, "Cannot collect payment for a cancelled bill.");
      if (amount > Number(order.amount_due)) throw new HttpError(400, "POS amount exceeds the current balance due.");

      const idempotencyKey = request.headers.get("Idempotency-Key") || crypto.randomUUID();
      const transactionDateTime = paytmDateTime();
      const merchantTransactionId = crypto.randomUUID().replace(/-/g, "").toUpperCase();
      const created = await rpc(env, "create_washnest_paytm_pos_transaction", {
        p_order_id: orderId,
        p_amount: money(amount),
        p_actor: actor,
        p_idempotency_key: idempotencyKey,
        p_paytm_mid: config.mid,
        p_paytm_tid: config.tid,
        p_merchant_transaction_id: merchantTransactionId,
        p_merchant_reference_no: order.order_number,
        p_transaction_datetime: transactionDateTime
      });
      const transaction = created?.transaction || created;
      if (!created?.created) return json(publicPaytmTransaction(transaction));

      const saleBody = {
        paytmMid: config.mid,
        paytmTid: config.tid,
        transactionDateTime,
        merchantTransactionId,
        merchantReferenceNo: String(order.order_number || "").slice(0, 32),
        transactionAmount
      };

      try {
        const response = await callPaytmPos(config, "/ecr/payment/request", saleBody);
        const result = classifyPaytmResponse(response);
        const saleStatus = result === "failed" ? "failed"
          : result === "pending" ? "pending"
            : result === "unknown" ? "unknown" : "accepted";
        const updated = await rpc(env, "set_washnest_paytm_pos_sale_response", {
          p_transaction_id: transaction.id,
          p_status: saleStatus,
          p_response: response,
          p_actor: actor
        });
        return json(publicPaytmTransaction(updated), saleStatus === "failed" ? 200 : 202);
      } catch (error) {
        const updated = await rpc(env, "set_washnest_paytm_pos_sale_response", {
          p_transaction_id: transaction.id,
          p_status: "unknown",
          p_response: { networkError: true, message: String(error.message || "Paytm request outcome is unknown").slice(0, 500) },
          p_actor: actor
        });
        return json(publicPaytmTransaction(updated), 202);
      }
    }

    if (path.length === 5 && path[2] === "paytm" && path[4] === "status" && method === "POST") {
      requireRole({ staff: staff }, ["owner", "manager", "cashier"]);
      const orderId = positiveId(path[1]);
      const transaction = await paytmTransactionForOrder(env, orderId, path[3]);
      const isVoid = transaction.status === "void_pending";
      if (!isVoid && ["success", "failed", "voided"].includes(transaction.status)) return json(publicPaytmTransaction(transaction));
      const config = requirePaytmConfig(env);

      try {
        await rpc(env, "claim_washnest_paytm_pos_status_check", {
          p_transaction_id: transaction.id,
          p_actor: actor,
          p_is_void: isVoid
        });
      } catch (error) {
        if (String(error.message || "").includes("Wait at least 10 seconds")) {
          throw new HttpError(429, "Paytm status is checked every 10 seconds. Try again shortly.");
        }
        throw error;
      }

      const statusBody = {
        paytmMid: transaction.paytm_mid,
        paytmTid: transaction.paytm_tid,
        transactionDateTime: transaction.transaction_datetime,
        merchantTransactionId: transaction.merchant_transaction_id
      };
      if (isVoid) statusBody.event = "VOID";

      try {
        const response = await callPaytmPos(config, "/ecr/V2/payment/status", statusBody);
        const updated = await rpc(env, "complete_washnest_paytm_pos_status", {
          p_transaction_id: transaction.id,
          p_response: response,
          p_actor: actor,
          p_is_void: isVoid
        });
        return json(publicPaytmTransaction(updated));
      } catch (error) {
        return json(publicPaytmTransaction({
          ...transaction,
          status_check_error: String(error.message || "Status enquiry failed").slice(0, 300),
          status_check_pending: true
        }), 202);
      }
    }

    if (path.length === 5 && path[2] === "paytm" && path[4] === "void" && method === "POST") {
      requireRole({ staff: staff }, ["owner", "manager"]);
      const orderId = positiveId(path[1]);
      const transaction = await paytmTransactionForOrder(env, orderId, path[3]);
      if (transaction.status !== "success") {
        throw new HttpError(400, "Only a Paytm POS payment confirmed as successful can be voided.");
      }
      if (indiaDate(new Date(transaction.created_at)) !== indiaDate(new Date())) {
        throw new HttpError(400, "Paytm EDC void is available only on the same business day as the sale.");
      }
      const config = requirePaytmConfig(env);
      const claim = await rpc(env, "claim_washnest_paytm_pos_void_request", {
        p_transaction_id: transaction.id,
        p_actor: actor
      });
      const claimedTransaction = claim?.transaction || claim;
      if (!claim?.created) return json(publicPaytmTransaction(claimedTransaction));

      const voidBody = {
        paytmTid: transaction.paytm_tid,
        paytmMid: transaction.paytm_mid,
        merchantTransactionId: transaction.merchant_transaction_id,
        transactionDateTime: transaction.transaction_datetime
      };

      try {
        const response = await callPaytmPos(config, "/ecr/void", voidBody);
        const result = classifyPaytmResponse(response);
        const voidStatus = result === "failed" ? "failed" : result === "unknown" ? "unknown" : "accepted";
        const updated = await rpc(env, "set_washnest_paytm_pos_void_response", {
          p_transaction_id: transaction.id,
          p_status: voidStatus,
          p_response: response,
          p_actor: actor
        });
        return json(publicPaytmTransaction(updated), voidStatus === "failed" ? 200 : 202);
      } catch (error) {
        const updated = await rpc(env, "set_washnest_paytm_pos_void_response", {
          p_transaction_id: transaction.id,
          p_status: "unknown",
          p_response: { networkError: true, message: String(error.message || "Paytm void outcome is unknown").slice(0, 500) },
          p_actor: actor
        });
        return json(publicPaytmTransaction(updated), 202);
      }
    }
  }

  if (path[0] === "prices") {
    if (path.length === 1 && method === "GET") {
      const query = { select: "*", order: "service_type.asc,category.asc,item_name.asc" };
      if (url.searchParams.get("active_only") !== "false") query.active = "eq.true";
      if (url.searchParams.get("service_type")) query.service_type = "eq." + url.searchParams.get("service_type");
      if (url.searchParams.get("category")) query.category = "eq." + url.searchParams.get("category");
      return json(await rows(env, "prices", query));
    }
    if (path.length === 1 && method === "POST") {
      requireRole({ staff: staff }, ["owner", "manager"]);
      const body = await bodyJson(request);
      if (!String(body.item_name || "").trim()) throw new HttpError(400, "Item name is required.");
      const basePrice = Number(body.price);
      const perKgPrice = body.price_per_kg == null || body.price_per_kg === "" ? null : Number(body.price_per_kg);
      if (!["wash_fold", "iron", "dry_clean"].includes(body.service_type)
          || !["clothing", "bedding", "household", "accessories"].includes(body.category || "clothing")
          || !Number.isFinite(basePrice) || basePrice < 0
          || (perKgPrice !== null && (!Number.isFinite(perKgPrice) || perKgPrice < 0))) {
        throw new HttpError(400, "Enter a valid service, category and non-negative price.");
      }
      const value = await insertRow(env, "prices", {
        service_type: body.service_type, item_name: String(body.item_name).trim(),
        category: body.category || "clothing", price: basePrice,
        price_per_kg: perKgPrice,
        is_per_kg: Boolean(body.is_per_kg), minimum_kg: body.minimum_kg || null,
        active: body.active !== false
      });
      await audit(env, actor, "price.created", "price", value.id, {});
      return json(value, 201);
    }
    if (path.length === 2 && method === "PATCH") {
      requireRole({ staff: staff }, ["owner", "manager"]);
      const id = positiveId(path[1]);
      const current = await rows(env, "prices", { id: "eq." + id, limit: 1 });
      if (!current.length) throw new HttpError(404, "Price item not found.");
      const body = await bodyJson(request);
      const basePrice = body.price === undefined ? Number(current[0].price) : Number(body.price);
      const perKgPrice = body.price_per_kg === undefined ? current[0].price_per_kg : (body.price_per_kg === null || body.price_per_kg === "" ? null : Number(body.price_per_kg));
      const serviceType = body.service_type || current[0].service_type;
      const category = body.category || current[0].category;
      if (!["wash_fold", "iron", "dry_clean"].includes(serviceType)
          || !["clothing", "bedding", "household", "accessories"].includes(category)
          || !Number.isFinite(basePrice) || basePrice < 0
          || (perKgPrice !== null && (!Number.isFinite(Number(perKgPrice)) || Number(perKgPrice) < 0))) {
        throw new HttpError(400, "Enter a valid service, category and non-negative price.");
      }
      const value = {
        service_type: serviceType,
        item_name: String(body.item_name || current[0].item_name).trim(),
        category: category,
        price: basePrice,
        price_per_kg: perKgPrice,
        is_per_kg: body.is_per_kg === undefined ? current[0].is_per_kg : Boolean(body.is_per_kg),
        minimum_kg: body.minimum_kg === undefined ? current[0].minimum_kg : body.minimum_kg,
        active: body.active === undefined ? current[0].active : Boolean(body.active)
      };
      return json(await patchRow(env, "prices", id, value));
    }
    if (path.length === 2 && method === "DELETE") {
      requireRole({ staff: staff }, ["owner", "manager"]);
      const updated = await patchRow(env, "prices", positiveId(path[1]), { active: false });
      if (!updated) throw new HttpError(404, "Price item not found.");
      return json({ success: true });
    }
  }

  if (path[0] === "expenses") {
    if (path.length === 1 && method === "GET") {
      requireRole({ staff: staff }, ["owner", "manager"]);
      return json(await getExpenses(env, url));
    }
    if (path.length === 1 && method === "POST") {
      requireRole({ staff: staff }, ["owner", "manager"]);
      const body = await bodyJson(request);
      const amount = Number(body.amount);
      if (!EXPENSE_CATEGORIES.has(body.category) || !Number.isFinite(amount) || amount <= 0
          || !PAYMENT_MODES.has(body.payment_mode || "cash")) {
        throw new HttpError(400, "Enter a valid expense category, payment mode and positive amount.");
      }
      const expense = await insertRow(env, "expenses", {
        date: body.date || indiaDate(new Date()), category: body.category,
        description: body.description || null, amount: money(amount),
        payment_mode: body.payment_mode || "cash", reference: body.reference || null,
        created_at: new Date().toISOString()
      });
      await audit(env, actor, "expense.created", "expense", expense.id, {});
      return json(expense, 201);
    }
    if (path.length === 2 && method === "DELETE") {
      requireRole({ staff: staff }, ["owner", "manager"]);
      const id = positiveId(path[1]);
      const current = await rows(env, "expenses", { id: "eq." + id, limit: 1 });
      if (!current.length) throw new HttpError(404, "Expense not found.");
      await dbRequest(env, "expenses", { method: "DELETE", query: { id: "eq." + id } });
      await audit(env, actor, "expense.deleted", "expense", id, {});
      return json({ success: true });
    }
  }

  if (path[0] === "dashboard" && method === "GET") {
    requireRole({ staff: staff }, ["owner", "manager"]);
    return json(await dashboard(env));
  }

  if (path[0] === "reports" && path[1] === "daily" && method === "GET") {
    requireRole({ staff: staff }, ["owner", "manager"]);
    return json(await dailyReport(env, url.searchParams.get("date") || indiaDate(new Date())));
  }

  if (path[0] === "settings") {
    if (path.length === 1 && method === "GET") {
      const settings = await rows(env, "settings", { order: "key.asc" });
      return json(settings.filter((item) => SETTINGS_KEYS.has(item.key)));
    }
    if (path.length === 2 && method === "PUT") {
      requireRole({ staff: staff }, ["owner"]);
      const key = path[1];
      if (!SETTINGS_KEYS.has(key)) throw new HttpError(400, "This setting cannot be changed.");
      const body = await bodyJson(request);
      const result = await rpc(env, "update_washnest_setting", {
        p_key: key, p_value: String(body.value), p_actor: actor
      });
      await audit(env, actor, "setting.updated", "setting", key, {});
      return json(result);
    }
  }

  if (path[0] === "admin") {
    requireRole({ staff: staff }, ["owner"]);
    if (path[1] === "data-counts" && method === "GET") {
      const names = ["customers", "orders", "prices", "expenses", "settings"];
      const counts = await Promise.all(names.map((name) => exactCount(env, name, {})));
      return json(Object.fromEntries(names.map((name, index) => [name, counts[index]])));
    }
    if (path[1] === "backup" && method === "GET") return json(await getBackup(env));
    if (path[1] === "backup" && method === "POST") {
      const body = await bodyJson(request);
      const backup = body.backup || body;
      if (!backup || backup.format !== "washnest-browser-backup" || backup.version !== 1 || !backup.data) {
        throw new HttpError(400, "This is not a supported Wash Nest backup.");
      }
      const result = await rpc(env, "restore_washnest_backup", { p_data: backup.data, p_actor: actor });
      return json(result);
    }
    if (path[1] === "archive" && method === "GET") {
      const until = url.searchParams.get("until");
      const orders = await archiveOrders(env, until);
      return json({
        format: "washnest-orders-archive", version: 1, exported_at: new Date().toISOString(),
        data: { orders: orders }
      });
    }
    if (path[1] === "archive" && method === "DELETE") {
      const until = url.searchParams.get("until");
      if (!until) throw new HttpError(400, "Choose an archive date.");
      const deleted = await rpc(env, "delete_archived_washnest_orders", { p_until_date: until, p_actor: actor });
      return json({ deleted: Number(deleted || 0) });
    }
  }

  throw new HttpError(404, "Billing API endpoint not found.");
}

export async function onRequest(context) {
  try {
    const request = context.request;
    const url = new URL(request.url);
    if (url.pathname === "/api/health" && request.method === "GET") {
      getEnv(context.env);
      return json({ status: "ok", service: "washnest-billing-api" });
    }
    if (!url.pathname.startsWith(API_PREFIX)) return json({ error: "Not found." }, 404);
    const session = await authenticate(request, context.env);
    return await handleApi(request, context.env, session.user, session.staff);
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status);
    console.error("Wash Nest billing API error", error);
    return json({ error: "The billing request could not be completed. Check the request and try again." }, 500);
  }
}
