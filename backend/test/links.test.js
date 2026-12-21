const test = require("node:test");
const assert = require("node:assert");
const { buildAffiliateLink, normalizeLandingPath } = require("../services/affiliateLink");
const { normalizeMobile } = require("../services/mobile");
const { getOrderBase, calculateCommission } = require("../services/commissionCalculator");

const shop = {
  shop: "xtovia.myshopify.com",
  storeUrl: "https://xtovia.com",
  settings: { couponPercent: 10, landingPath: "/products/hair-revival-system" },
};

test("link with a discount code goes through /discount", () => {
  assert.strictEqual(
    buildAffiliateLink({ refCode: "PRIYAK7Q2", couponCode: "PRIYAK7Q2" }, shop),
    "https://xtovia.com/discount/PRIYAK7Q2?redirect=/products/hair-revival-system?ref=PRIYAK7Q2"
  );
});

test("tracking-only link when discount is 0%", () => {
  const s = { ...shop, settings: { ...shop.settings, couponPercent: 0 } };
  assert.strictEqual(
    buildAffiliateLink({ refCode: "PRIYAK7Q2", couponCode: "PRIYAK7Q2" }, s),
    "https://xtovia.com/products/hair-revival-system?ref=PRIYAK7Q2"
  );
});

test("falls back to the myshopify domain", () => {
  assert.strictEqual(
    buildAffiliateLink({ refCode: "A1" }, { shop: "b.myshopify.com", settings: { couponPercent: 0 } }),
    "https://b.myshopify.com/?ref=A1"
  );
});

test("landing page accepts paths and pasted URLs", () => {
  assert.strictEqual(normalizeLandingPath("products/x"), "/products/x");
  assert.strictEqual(normalizeLandingPath("https://xtovia.com/products/x?y=1"), "/products/x");
  assert.strictEqual(normalizeLandingPath(""), "/");
});

test("mobile numbers", () => {
  assert.strictEqual(normalizeMobile("98765 43210"), "+919876543210");
  assert.strictEqual(normalizeMobile("+91-9876543210"), "+919876543210");
  assert.strictEqual(normalizeMobile("09876543210"), "+919876543210");
  assert.strictEqual(normalizeMobile("+1 415 555 0100"), "+14155550100");
  assert.strictEqual(normalizeMobile("12345"), null);
  assert.strictEqual(normalizeMobile("+91 12345"), null);
});

test("commission is on products after discount, without tax", () => {
  const order = { current_subtotal_price: "1180.00", current_total_tax: "180.00", taxes_included: true };
  assert.strictEqual(getOrderBase(order), 1000);
  assert.strictEqual(calculateCommission(1000, 10), 100);
});
