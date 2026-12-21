const test = require("node:test");
const assert = require("node:assert");
const path = require("path");

process.env.SHOPIFY_API_KEY = "test-client-id";
process.env.SHOPIFY_API_SECRET = "hush";
process.env.MONGO_URI = "mongodb://unused";
process.env.JWT_SECRET = "x";

// No database here: pretend the connection is up
require.cache[path.join(__dirname, "../config/db.js")] = {
  id: "db", filename: "db", loaded: true, exports: { connectDB: async () => {} },
};
const app = require("../app");

let server, base;
test.before(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

test("admin page is served with the client ID and frame rules", async () => {
  const res = await fetch(`${base}/app?shop=brand.myshopify.com&host=abc`);
  assert.strictEqual(res.status, 200);
  const html = await res.text();
  assert.match(html, /<meta name="shopify-api-key" content="test-client-id"/);
  assert.match(res.headers.get("content-security-policy"), /frame-ancestors https:\/\/admin\.shopify\.com https:\/\/brand\.myshopify\.com;/);
  for (const p of ["/", "/app/review", "/app/settings"]) {
    assert.strictEqual((await fetch(base + p)).status, 200, p);
  }
});

test("bad shop param isn't put in the frame rules", async () => {
  const res = await fetch(`${base}/app?shop=evil.com%20https://x`);
  assert.strictEqual(res.headers.get("content-security-policy"), "frame-ancestors https://admin.shopify.com;");
});

test("admin API needs a Shopify session and asks App Bridge to retry", async () => {
  const res = await fetch(`${base}/api/admin/me`);
  assert.strictEqual(res.status, 401);
  assert.strictEqual(res.headers.get("x-shopify-retry-invalid-session-request"), "1");
});

test("webhooks without a signature are refused", async () => {
  const res = await fetch(`${base}/webhooks/orders-paid`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
  });
  assert.strictEqual(res.status, 401);
});

test("app proxy without a signature is refused", async () => {
  assert.strictEqual((await fetch(`${base}/proxy/click?ref=A`)).status, 401);
});

test("old admin routes are gone", async () => {
  for (const p of ["/api/affiliates/report", "/api/payouts", "/admin"]) {
    assert.strictEqual((await fetch(base + p)).status, 404, p);
  }
});
