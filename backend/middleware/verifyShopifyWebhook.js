const crypto = require("crypto");
const { isValidShopDomain } = require("../config/shopify");

// Confirms a webhook really came from Shopify, not someone faking orders.
// Webhooks set up in shopify.app.toml are signed with the app's client secret.
// On success: req.shopifyPayload (the JSON body) and req.shop ("brand.myshopify.com")
module.exports = function verifyShopifyWebhook(req, res, next) {
  const hmacHeader = req.get("X-Shopify-Hmac-Sha256");
  const secret = process.env.SHOPIFY_API_SECRET;

  if (!hmacHeader || !secret || !Buffer.isBuffer(req.body)) {
    return res.status(401).send("Unauthorized");
  }

  const expected = Buffer.from(crypto.createHmac("sha256", secret).update(req.body).digest("base64"));
  const received = Buffer.from(hmacHeader);
  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) {
    return res.status(401).send("Invalid signature");
  }

  const shop = String(req.get("X-Shopify-Shop-Domain") || "").toLowerCase();
  if (!isValidShopDomain(shop)) return res.status(400).send("Missing shop");

  try {
    req.shopifyPayload = JSON.parse(req.body.toString("utf8"));
  } catch {
    return res.status(400).send("Invalid JSON");
  }

  req.shop = shop;
  next();
};
