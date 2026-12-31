import test from "node:test";
import assert from "node:assert/strict";
import { onRequest } from "../src/worker/billing-api.js";

const configuredEnv = {
  SUPABASE_URL: "https://washnest-test.supabase.co",
  SUPABASE_ANON_KEY: "public-test-key",
  SUPABASE_SERVICE_ROLE_KEY: "server-only-test-key"
};

function context(path, env = configuredEnv, method = "GET", headers = {}) {
  return {
    request: new Request("https://billing.test" + path, { method, headers }),
    env
  };
}

test("health endpoint reports configured API status", async () => {
  const response = await onRequest(context("/api/health"));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    status: "ok",
    service: "washnest-billing-api"
  });
});

test("health endpoint refuses to report healthy without server secrets", async () => {
  const response = await onRequest(context("/api/health", {}));
  assert.equal(response.status, 503);
});

test("billing API requires an authenticated Supabase session", async () => {
  const response = await onRequest(context("/api/me"));
  assert.equal(response.status, 401);
  assert.match((await response.json()).error, /Sign in/);
});

test("unknown non-API paths are not handled by the billing function", async () => {
  const response = await onRequest(context("/not-an-api-route"));
  assert.equal(response.status, 404);
});
