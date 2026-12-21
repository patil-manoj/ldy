import {
  amountInPaise,
  corsHeaders,
  getServiceClient,
  isCorsPreflight,
  jsonResponse,
  makeMerchantTransactionId,
  paytmConfig,
  paytmDateTime,
  paytmPost,
  requireUser,
} from "../_shared/paytm.ts";

Deno.serve(async (req) => {
  if (isCorsPreflight(req)) return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  try {
    const user = await requireUser(req);
    const { order_id, amount } = await req.json();
    const amountPaise = amountInPaise(amount);
    const client = getServiceClient();

    const { data: order, error: orderError } = await client
      .from("orders")
      .select("id, order_number, amount_due, status")
      .eq("id", order_id)
      .single();
    if (orderError || !order) return jsonResponse({ error: "Order not found" }, 404);
    if (order.status === "cancelled") return jsonResponse({ error: "Cancelled orders cannot accept payment" }, 409);
    if (amountPaise > Math.round(Number(order.amount_due) * 100)) {
      return jsonResponse({ error: "Payment amount exceeds the current balance due" }, 400);
    }

    const { data: existing } = await client
      .from("paytm_pos_transactions")
      .select("id, merchant_transaction_id, amount, status")
      .eq("order_id", order.id)
      .eq("status", "pending")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (existing) {
      if (Math.round(Number(existing.amount) * 100) !== amountPaise) {
        return jsonResponse({
          error: "A different Paytm payment is already pending for this order. Check its status before starting another amount.",
          status: "pending",
          merchant_transaction_id: existing.merchant_transaction_id,
          amount: Number(existing.amount),
        }, 409);
      }
      return jsonResponse({
        status: "pending",
        merchant_transaction_id: existing.merchant_transaction_id,
        amount: Number(existing.amount),
        reused_existing_request: true,
      });
    }

    const config = paytmConfig();
    const merchantTransactionId = makeMerchantTransactionId();
    const transactionDateTime = paytmDateTime();
    const amountRupees = amountPaise / 100;
    const { data: transaction, error: insertError } = await client
      .from("paytm_pos_transactions")
      .insert({
        order_id: order.id,
        merchant_transaction_id: merchantTransactionId,
        amount: amountRupees,
        amount_paise: amountPaise,
        transaction_datetime: transactionDateTime,
        status: "pending",
        created_by: user.id,
      })
      .select()
      .single();

    if (insertError) throw insertError;

    const requestBody = {
      paytmMid: config.mid,
      paytmTid: config.tid,
      transactionDateTime,
      merchantTransactionId,
      merchantReferenceNo: String(order.order_number).replace(/[^a-zA-Z0-9]/g, "").slice(0, 32),
      transactionAmount: String(amountPaise),
      merchantExtendedInfo: {
        autoAccept: "True",
        paymentMode: "QR",
      },
    };

    try {
      const payload = await paytmPost("/ecr/payment/request", requestBody);
      const resultInfo = payload?.body?.resultInfo || {};
      const failed = resultInfo.resultStatus === "F"
        || (resultInfo.resultCode && !["0009", "0000"].includes(String(resultInfo.resultCode)));
      await client
        .from("paytm_pos_transactions")
        .update({
          status: failed ? "failed" : "pending",
          sale_response: payload,
          updated_at: new Date().toISOString(),
        })
        .eq("id", transaction.id);

      return jsonResponse({
        status: failed ? "failed" : "pending",
        merchant_transaction_id: merchantTransactionId,
        amount: amountRupees,
        paytm_result_code: resultInfo.resultCode || null,
        paytm_result_message: resultInfo.resultMsg || null,
      });
    } catch (error) {
      await client
        .from("paytm_pos_transactions")
        .update({ sale_response: { transport_error: String(error) }, updated_at: new Date().toISOString() })
        .eq("id", transaction.id);
      return jsonResponse({
        status: "pending",
        merchant_transaction_id: merchantTransactionId,
        amount: amountRupees,
        message: "The request may have reached the terminal. Check its status before retrying.",
      });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to start Paytm POS payment";
    const status = message.includes("Authentication") || message.includes("signed-in") ? 401 : 400;
    return jsonResponse({ error: message }, status);
  }
});
