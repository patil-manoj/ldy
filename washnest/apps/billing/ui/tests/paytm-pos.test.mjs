import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyPaytmResponse,
  generatePaytmChecksum,
  getPaytmBaseUrl,
  getPaytmConfig,
  getPaytmPosConfigStatus,
  toPaytmPaise,
  verifyPaytmChecksum
} from "../src/worker/paytm-pos.js";

test("Paytm checksum generation follows the merchant checksum format", async () => {
  const body = {
    paytmMid: "MID123456789012345",
    merchantTransactionId: "ABC12345678901234567890123456789",
    transactionAmount: "12900"
  };
  const checksum = await generatePaytmChecksum(body, "1234567890123456", "YWJj");
  assert.ok(checksum.length > 0);
  assert.equal(await verifyPaytmChecksum(body, "1234567890123456", checksum), true);
  assert.equal(await verifyPaytmChecksum({ ...body, transactionAmount: "13000" }, "1234567890123456", checksum), false);
});

test("Paytm checksum rejects an invalid merchant key length", async () => {
  await assert.rejects(
    () => generatePaytmChecksum({ amount: "100" }, "too-short"),
    /exactly 16 bytes/
  );
});

test("Paytm amount is converted to paise without decimal separators", () => {
  assert.equal(toPaytmPaise(1), "100");
  assert.equal(toPaytmPaise(129), "12900");
  assert.equal(toPaytmPaise(12.5), "1250");
  assert.throws(() => toPaytmPaise(0), /positive/);
  assert.throws(() => toPaytmPaise(10000000000), /12-digit/);
});

test("Paytm sale acknowledgement is not classified as a captured payment", () => {
  assert.equal(classifyPaytmResponse({
    body: { resultInfo: { resultStatus: "A", resultCodeId: "0009" } }
  }), "accepted");
});

test("Paytm status response distinguishes success, pending and failed", () => {
  assert.equal(classifyPaytmResponse({
    body: { resultInfo: { resultStatus: "S", resultCodeId: "0000" } }
  }), "success");
  assert.equal(classifyPaytmResponse({
    body: { resultInfo: { resultStatus: "01", resultCodeId: "00", resultCode: "SUCCESS" } }
  }), "success");
  assert.equal(classifyPaytmResponse({
    body: { resultInfo: { resultStatus: "U", resultCodeId: "0010" } }
  }), "pending");
  assert.equal(classifyPaytmResponse({
    body: { resultInfo: { resultStatus: "F", resultCodeId: "0011" } }
  }), "failed");
  assert.equal(classifyPaytmResponse({
    body: { resultInfo: { resultStatus: "F", resultCodeId: "0182" } }
  }), "failed");
});

test("Paytm EDC environment uses the documented staging and production hosts", () => {
  assert.equal(getPaytmBaseUrl("staging"), "https://securegw-stage.paytmpayments.in");
  assert.equal(getPaytmBaseUrl("production"), "https://securegw-edc.paytmpayments.in");
});

test("Paytm POS sales require valid EDC credentials and an explicit enable flag", () => {
  const base = {
    PAYTM_POS_ENABLED: "true",
    PAYTM_POS_ENV: "staging",
    PAYTM_POS_MID: "FINALE32321107827478",
    PAYTM_POS_TID: "12345678",
    PAYTM_POS_CHANNEL_ID: "RIL",
    PAYTM_POS_MERCHANT_KEY: "1234567890123456"
  };

  assert.deepEqual(getPaytmPosConfigStatus(base), {
    enabled: true,
    configured: true,
    ledgerEnabled: true,
    environment: "staging"
  });
  assert.equal(getPaytmConfig(base).tid, "12345678");
  assert.equal(getPaytmPosConfigStatus({ ...base, PAYTM_POS_TID: "TID" }).enabled, false);
  assert.equal(getPaytmPosConfigStatus({ ...base, PAYTM_POS_MID: "M".repeat(21) }).configured, false);
  assert.equal(getPaytmPosConfigStatus({ ...base, PAYTM_POS_MERCHANT_KEY: "short" }).configured, false);
  assert.equal(getPaytmPosConfigStatus({ ...base, PAYTM_POS_ENV: "test" }).configured, false);
});

test("POS reconciliation can remain enabled while new sales are disabled", () => {
  const config = {
    PAYTM_POS_ENABLED: "false",
    PAYTM_POS_LEDGER_ENABLED: "true",
    PAYTM_POS_ENV: "staging",
    PAYTM_POS_MID: "FINALE32321107827478",
    PAYTM_POS_TID: "12345678",
    PAYTM_POS_CHANNEL_ID: "RIL",
    PAYTM_POS_MERCHANT_KEY: "1234567890123456"
  };
  assert.deepEqual(getPaytmPosConfigStatus(config), {
    enabled: false,
    configured: true,
    ledgerEnabled: true,
    environment: "staging"
  });
  assert.equal(getPaytmConfig(config).environment, "staging");
});
