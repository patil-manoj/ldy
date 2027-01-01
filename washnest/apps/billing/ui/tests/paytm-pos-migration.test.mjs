import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const migration = readFileSync(
  new URL("../../../../../supabase/paytm_pos_migration.sql", import.meta.url),
  "utf8"
);

function functionBody(name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const expression = new RegExp(
    `create or replace function public\\.${escaped}\\([\\s\\S]*?\\n\\$[A-Za-z_0-9]*\\$;`,
    "i"
  );
  const match = migration.match(expression);
  assert.ok(match, `Missing function definition: ${name}`);
  return match[0];
}

test("Paytm migration contains one definition per database function", () => {
  const names = [
    "ensure_washnest_payment_status",
    "create_washnest_paytm_pos_transaction",
    "prevent_washnest_order_change_with_pending_paytm",
    "set_washnest_paytm_pos_sale_response",
    "claim_washnest_paytm_pos_status_check",
    "set_washnest_paytm_pos_void_response",
    "complete_washnest_paytm_pos_status",
    "clear_washnest_paytm_pos_on_order_truncate",
    "record_washnest_paytm_pos_payment",
    "record_washnest_payment",
    "claim_washnest_paytm_pos_void_request"
  ];

  for (const name of names) {
    const count = migration.match(new RegExp(
      `create or replace function public\\.${name}\\(`,
      "g"
    ))?.length || 0;
    assert.equal(count, 1, `${name} should be defined once`);
  }
});

test("Paytm migration has complete transaction ID validation and balanced dollar quotes", () => {
  assert.match(migration, /!~ '\^\[A-Za-z0-9\]\{8,32\}\$' then/);
  assert.doesNotMatch(migration, /!~ '\^\[A-Za-z0-9\]\{8,32\}\s*\n/);

  const delimiters = migration.match(/\$[A-Za-z_0-9]*\$/g) || [];
  const counts = new Map();
  for (const delimiter of delimiters) counts.set(delimiter, (counts.get(delimiter) || 0) + 1);
  for (const [delimiter, count] of counts) {
    assert.equal(count % 2, 0, `Unbalanced SQL dollar quote: ${delimiter}`);
  }
});

test("POS creation and manual payments share an order-level database lock", () => {
  const createPos = functionBody("create_washnest_paytm_pos_transaction");
  const manualPayment = functionBody("record_washnest_payment");

  assert.match(createPos, /washnest-payment-order:/);
  assert.match(createPos, /initiating', 'accepted', 'pending', 'unknown', 'void_pending/);
  assert.match(manualPayment, /washnest-payment-order:/);
  assert.match(manualPayment, /initiating', 'accepted', 'pending', 'unknown', 'void_pending/);
});

test("POS success records a payment and changes the ledger in one transaction", () => {
  const complete = functionBody("complete_washnest_paytm_pos_status");
  const insertPayment = functionBody("record_washnest_paytm_pos_payment");

  assert.match(complete, /record_washnest_paytm_pos_payment\(v_txn\.id, p_actor\)/);
  assert.match(insertPayment, /insert into public\.payments/);
  assert.match(insertPayment, /update public\.orders/);
  assert.match(insertPayment, /update public\.customers/);
});

test("confirmed POS void restores the customer balance and recalculates mixed payment mode", () => {
  const complete = functionBody("complete_washnest_paytm_pos_status");

  assert.match(complete, /status='voided'/);
  assert.match(complete, /outstanding_balance=round\(c\.outstanding_balance \+ v_txn\.amount,2\)/);
  assert.match(complete, /count\(distinct p\.mode\)/);
  assert.match(complete, /p_is_void/);
});

test("duplicate void calls are claimed before external execution", () => {
  const claim = functionBody("claim_washnest_paytm_pos_void_request");

  assert.match(claim, /for update/i);
  assert.match(claim, /status = 'void_pending'/);
  assert.match(claim, /created', false/);
});
