import test from "node:test";
import assert from "node:assert/strict";
import { isMissingPaymentsStatusColumn } from "../src/worker/postgrest-errors.js";
import { readFileSync } from "node:fs";

const root = new URL("../../../../../", import.meta.url);
const schema = readFileSync(new URL("supabase/schema.sql", root), "utf8");
const backend = readFileSync(new URL("supabase/billing_backend_migration.sql", root), "utf8");
const compatibility = readFileSync(new URL("supabase/payments_status_compatibility_migration.sql", root), "utf8");
const worker = readFileSync(new URL("washnest/apps/billing/ui/src/worker/billing-api.js", root), "utf8");

test("fresh schema defines captured as the default payment status", () => {
  assert.match(schema, /create table if not exists public\.payments \([\s\S]*?status text not null default 'captured'/i);
  assert.match(schema, /payments_status_received_idx/);
});

test("core backend migration adds and constrains payment status", () => {
  assert.match(backend, /alter table public\.payments[\s\S]*?add column if not exists status text not null default 'captured'/i);
  assert.match(backend, /update public\.payments[\s\S]*?set status = 'captured'[\s\S]*?where status is null/i);
  assert.match(backend, /payments_status_check[\s\S]*?status in \('captured', 'voided'\)/i);
  assert.match(backend, /payments_status_received_idx/);
});

test("standalone compatibility migration is safe for old and updated databases", () => {
  assert.match(compatibility, /add column if not exists status text/i);
  assert.match(compatibility, /where status is null/i);
  assert.match(compatibility, /alter column status set default 'captured'/i);
  assert.match(compatibility, /alter column status set not null/i);
  assert.match(compatibility, /payments_status_check/);
  assert.match(compatibility, /create index if not exists payments_status_received_idx/i);
});

test("missing payment status errors are recognized across PostgreSQL and PostgREST formats", () => {
  assert.equal(isMissingPaymentsStatusColumn({
    code: "42703",
    message: "column payments.status does not exist"
  }), true);
  assert.equal(isMissingPaymentsStatusColumn({
    code: "PGRST204",
    message: "Could not find the 'status' column of 'payments' in the schema cache"
  }), true);
  assert.equal(isMissingPaymentsStatusColumn({
    code: "42703",
    message: "column orders.unknown_field does not exist"
  }), false);
  assert.equal(isMissingPaymentsStatusColumn({
    code: "23505",
    message: "duplicate key value violates unique constraint"
  }), false);
});

test("compatibility migrations request a PostgREST schema refresh", () => {
  assert.match(compatibility, /notify pgrst, 'reload schema'/i);
  assert.match(backend, /notify pgrst, 'reload schema'/i);
});

test("dashboard and daily report gracefully support legacy schemas", () => {
  assert.match(worker, /async function capturedPayments\(env, window\)/);
  assert.match(worker, /isMissingPaymentsStatusColumn\(error\)/);
  assert.equal((worker.match(/capturedPayments\(env, window\)/g) || []).length, 3);
  assert.doesNotMatch(worker, /allRows\(env, "payments", \{ status: "eq\.captured"/);
});
