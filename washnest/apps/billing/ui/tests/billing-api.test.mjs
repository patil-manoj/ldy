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

test("new Supabase secret API keys are sent only in the apikey header", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const headers = new Headers(init.headers || {});
    requests.push({ url, headers });
    if (url.includes("/auth/v1/user")) {
      return new Response(JSON.stringify({ id: "user-1" }), { status: 200 });
    }
    if (url.includes("/rest/v1/staff_users")) {
      return new Response(JSON.stringify([{
        id: 1, auth_user_id: "user-1", display_name: "Owner", role: "owner", is_active: true
      }]), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("{}", { status: 200 });
  };

  try {
    const env = {
      SUPABASE_URL: "https://washnest-test.supabase.co",
      SUPABASE_ANON_KEY: "sb_publishable_test",
      SUPABASE_SERVICE_ROLE_KEY: "sb_secret_server_only"
    };
    const response = await onRequest(context("/api/me", env, "GET", {
      Authorization: "Bearer user-access-token"
    }));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).role, "owner");

    const databaseRequest = requests.find((request) => request.url.includes("/rest/v1/staff_users"));
    assert.ok(databaseRequest);
    assert.equal(databaseRequest.headers.get("apikey"), "sb_secret_server_only");
    assert.equal(databaseRequest.headers.get("authorization"), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("legacy Supabase service_role JWT remains supported", async () => {
  const originalFetch = globalThis.fetch;
  const legacyKey = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.test.signature";
  let databaseHeaders = null;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes("/auth/v1/user")) {
      return new Response(JSON.stringify({ id: "user-1" }), { status: 200 });
    }
    if (url.includes("/rest/v1/staff_users")) {
      databaseHeaders = new Headers(init.headers || {});
      return new Response(JSON.stringify([{
        id: 1, auth_user_id: "user-1", display_name: "Owner", role: "owner", is_active: true
      }]), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  };

  try {
    const env = {
      SUPABASE_URL: "https://washnest-test.supabase.co",
      SUPABASE_ANON_KEY: "legacy-anon-key",
      SUPABASE_SERVICE_ROLE_KEY: legacyKey
    };
    const response = await onRequest(context("/api/me", env, "GET", {
      Authorization: "Bearer user-access-token"
    }));
    assert.equal(response.status, 200);
    assert.equal(databaseHeaders.get("apikey"), legacyKey);
    assert.equal(databaseHeaders.get("authorization"), "Bearer " + legacyKey);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
