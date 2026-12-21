import {
  corsHeaders,
  getServiceClient,
  isCorsPreflight,
  jsonResponse,
  paytmConfig,
  paytmPost,
  requireUser,
  verifyPaytmResponse,
} from "../_shared/paytm.ts";

Deno.serve(async (req) => {
  if (isCorsPreflight(req)) return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  try {
    await requireUser(req);
    const { merchant_transaction_id, order_id } = await req.json();
    if (!merchant_transaction_id && !order_id) {
      return jsonResponse({ error: "Provide merchant_transaction_id or order_id" }, 400);
    }

    const client = getServiceClient();
    let query = client.from("paytm_pos_transactions").select("*");
    if (merchant_transaction_id) {
      query = query.eq("merchant_transaction_id", merchant_transaction_id);
    } else {
      query = query.eq("order_id", order_id).order("created_at", { ascending: false }).limit(1);
    }
    const { data: transaction, error } = await query.maybeSingle();
    if (error) throw error;
    if (!transaction) return jsonResponse({ status: "not_found" });

    if (transaction.status === "success" || transaction.status === "failed") {
      return jsonResponse({
        status: transaction.status,
        merchant_transaction_id: transaction.merchant_transaction_id,
        amount: Number(transaction.amount),
        paytm_txn_id: transaction.paytm_txn_id,
      });
    }

    const config = paytmConfig();
    const requestBody = {
      paytmMid: config.mid,
      paytmTid: config.tid,
      transactionDateTime: transaction.transaction_datetime,
      merchantTransactionId: transaction.merchant_transaction_id,
    };
    const payload = await paytmPost("/ecr/V2/payment/status", requestBody);
    if (!await verifyPaytmResponse(payload, config.merchantKey)) {
      return jsonResponse({ error: "Paytm status response signature could not be verified" }, 502);
    }

    const body = payload.body || {};
    const resultInfo = body.resultInfo || {};
    const returnedMerchantId = body.merchantTransactionId || body.orderId;
    const returnedMid = body.paytmMid || body.mid;
    const returnedTid = body.paytmTid || body.tid;
    if (returnedMerchantId && returnedMerchantId !== transaction.merchant_transaction_id) {
      return jsonResponse({ error: "Paytm status response transaction ID mismatch" }, 502);
    }
    if (returnedMid && returnedMid !== config.mid) return jsonResponse({ error: "Paytm MID mismatch" }, 502);
    if (returnedTid && returnedTid !== config.tid) return jsonResponse({ error: "Paytm TID mismatch" }, 502);

    const returnedAmount = body.txnAmount ?? body.transactionAmount;
    if (returnedAmount != null && Number.isFinite(Number(returnedAmount))) {
      const returnedPaise = Math.round(Number(returnedAmount) * 100);
      if (returnedPaise !== Number(transaction.amount_paise)) {
        return jsonResponse({ error: "Paytm status response amount mismatch" }, 502);
      }
    }

    if (resultInfo.resultStatus === "S") {
      const paytmTxnId = body.txnId || body.paytmTxnId || body.transactionId || null;
      const { error: settleError } = await client.rpc("settle_paytm_pos_payment", {
        p_transaction_id: transaction.id,
        p_paytm_txn_id: paytmTxnId,
        p_status_response: payload,
      });
      if (settleError) throw settleError;
      return jsonResponse({
        status: "success",
        merchant_transaction_id: transaction.merchant_transaction_id,
        amount: Number(transaction.amount),
        paytm_txn_id: paytmTxnId,
      });
    }

    if (resultInfo.resultStatus === "F") {
      await client.from("paytm_pos_transactions").update({
        status: "failed",
        status_response: payload,
        updated_at: new Date().toISOString(),
      }).eq("id", transaction.id);
      return jsonResponse({
        status: "failed",
        merchant_transaction_id: transaction.merchant_transaction_id,
        amount: Number(transaction.amount),
        paytm_result_code: resultInfo.resultCode || null,
        paytm_result_message: resultInfo.resultMsg || null,
      });
    }

    await client.from("paytm_pos_transactions").update({
      status_response: payload,
      updated_at: new Date().toISOString(),
    }).eq("id", transaction.id);

    return jsonResponse({
      status: "pending",
      merchant_transaction_id: transaction.merchant_transaction_id,
      amount: Number(transaction.amount),
      paytm_result_code: resultInfo.resultCode || null,
      paytm_result_message: resultInfo.resultMsg || null,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to check Paytm POS status";
    const statusCode = message.includes("Authentication") || message.includes("signed-in") ? 401 : 400;
    return jsonResponse({ error: message }, statusCode);
  }
});
