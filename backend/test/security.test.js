// Run: npm test
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");

process.env.SHOPIFY_API_KEY = "test-client-id";
process.env.SHOPIFY_API_SECRET = "hush";

const { verifyIdToken } = require("../middleware/shopifySession");
const verifyAppProxy = require("../middleware/verifyAppProxy");
const verifyShopifyWebhook = require("../middleware/verifyShopifyWebhook");

function idToken(overrides = {}, secret = "hush") {
  const now = Math.floor(Date.now() / 1000);
  return jwt.sign(
    {
      iss: "https://brand.myshopify.com/admin",
      dest: "https://brand.myshopify.com",
      aud: "test-client-id",
      sub: "42",
      exp: now + 60,
      nbf: now - 5,
      iat: now,
      ...overrides,
    },
    secret,
    { algorithm: "HS256", noTimestamp: true }
  );
}

test("ID token: valid token gives the shop", () => {
  assert.deepStrictEqual(verifyIdToken(idToken()).shop, "brand.myshopify.com");
});

test("ID token: rejects wrong secret, audience, issuer, expiry and other hosts", () => {
  assert.strictEqual(verifyIdToken(idToken({}, "wrong")), null);
  assert.strictEqual(verifyIdToken(idToken({ aud: "other-app" })), null);
  assert.strictEqual(verifyIdToken(idToken({ iss: "https://evil.myshopify.com/admin" })), null);
  assert.strictEqual(verifyIdToken(idToken({ exp: Math.floor(Date.now() / 1000) - 60 })), null);
  assert.strictEqual(
    verifyIdToken(idToken({ dest: "https://evil.com", iss: "https://evil.com/admin" })),
    null
  );
  assert.strictEqual(verifyIdToken("not-a-token"), null);
  assert.strictEqual(verifyIdToken(""), null);
});

function runMiddleware(mw, req) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      end() { resolve({ next: false, status: this.statusCode }); },
      send() { resolve({ next: false, status: this.statusCode }); },
    };
    mw(req, res, () => resolve({ next: true, req }));
  });
}

// Example request and signatures from shopify.dev "Authenticate app proxies" (secret "hush")
const PROXY_EXAMPLE =
  "/proxy/extra/path/components?extra=1&extra=2&shop=shop-name.myshopify.com&logged_in_customer_id=1&path_prefix=%2Fapps%2Fawesome_reviews&timestamp=1317327555&signature=4c68c8624d737112c91818c11017d24d334b524cb5c2b8ba08daa056f7395ddb";
const PROXY_ANON =
  "/proxy/extra/path/components?extra=1&extra=2&shop=shop-name.myshopify.com&logged_in_customer_id=&path_prefix=%2Fapps%2Fawesome_reviews&timestamp=1317327555&signature=e072b6d7e6622d85912a5214b860d3100dc1e73d9bc29f43796ac8c9ff8093cb";

test("App proxy: accepts Shopify's documented examples", async (t) => {
  t.mock.method(Date, "now", () => 1317327555 * 1000);
  for (const url of [PROXY_EXAMPLE, PROXY_ANON]) {
    const r = await runMiddleware(verifyAppProxy, { originalUrl: url });
    assert.strictEqual(r.next, true, url);
    assert.strictEqual(r.req.shop, "shop-name.myshopify.com");
  }
});

test("App proxy: rejects tampering, old requests and duplicate params", async (t) => {
  t.mock.method(Date, "now", () => 1317327555 * 1000);
  const tampered = PROXY_EXAMPLE.replace("extra=2", "extra=3");
  assert.strictEqual((await runMiddleware(verifyAppProxy, { originalUrl: tampered })).status, 401);
  const dupShop = PROXY_EXAMPLE + "&shop=evil.myshopify.com";
  assert.strictEqual((await runMiddleware(verifyAppProxy, { originalUrl: dupShop })).status, 401);
  t.mock.method(Date, "now", () => (1317327555 + 600) * 1000);
  assert.strictEqual((await runMiddleware(verifyAppProxy, { originalUrl: PROXY_EXAMPLE })).status, 401);
});

test("Webhook: checks the signature and reads the shop", async () => {
  const body = Buffer.from(JSON.stringify({ id: 1 }));
  const hmac = crypto.createHmac("sha256", "hush").update(body).digest("base64");
  const headers = { "x-shopify-hmac-sha256": hmac, "x-shopify-shop-domain": "brand.myshopify.com" };
  const req = { body, get: (h) => headers[h.toLowerCase()] };
  const ok = await runMiddleware(verifyShopifyWebhook, req);
  assert.strictEqual(ok.next, true);
  assert.strictEqual(ok.req.shop, "brand.myshopify.com");
  assert.deepStrictEqual(ok.req.shopifyPayload, { id: 1 });

  const bad = { body, get: (h) => ({ ...headers, "x-shopify-hmac-sha256": "AAAA" })[h.toLowerCase()] };
  assert.strictEqual((await runMiddleware(verifyShopifyWebhook, bad)).status, 401);
});
