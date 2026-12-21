const crypto = require("crypto");
const { isValidShopDomain } = require("../config/shopify");

// Requests from the storefront come through Shopify's app proxy:
//   shopper's browser -> brand.com/apps/affilink/... -> Shopify -> this server
// Shopify adds shop, timestamp and signature to the query string. Checking the
// signature proves the request passed through Shopify and which store it's for.
// On success: req.shop ("brand.myshopify.com")

const MAX_AGE_SECONDS = 90;
const SHOPIFY_PARAMS = ["shop", "timestamp", "signature", "path_prefix", "logged_in_customer_id"];

function parseQuery(rawQuery) {
  const params = new Map();
  for (const part of rawQuery.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    const decode = (s) => decodeURIComponent(s.replace(/\+/g, " "));
    const key = decode(eq === -1 ? part : part.slice(0, eq));
    const value = eq === -1 ? "" : decode(part.slice(eq + 1));
    if (!params.has(key)) params.set(key, []);
    params.get(key).push(value);
  }
  return params;
}

module.exports = function verifyAppProxy(req, res, next) {
  const secret = process.env.SHOPIFY_API_SECRET;
  if (!secret) return res.status(500).end();

  let params;
  try {
    const q = req.originalUrl.indexOf("?");
    params = parseQuery(q === -1 ? "" : req.originalUrl.slice(q + 1));
  } catch {
    return res.status(401).end();
  }

  if (SHOPIFY_PARAMS.some((name) => (params.get(name) || []).length > 1)) return res.status(401).end();

  const signature = (params.get("signature") || [])[0];
  const timestamp = (params.get("timestamp") || [])[0];
  const shop = String((params.get("shop") || [])[0] || "").toLowerCase();
  if (!signature || !/^[0-9]+$/.test(timestamp || "") || !isValidShopDomain(shop)) {
    return res.status(401).end();
  }
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > MAX_AGE_SECONDS) return res.status(401).end();

  params.delete("signature");
  const message = [...params.entries()]
    .map(([k, v]) => `${k}=${v.join(",")}`)
    .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
    .join("");

  const expected = Buffer.from(crypto.createHmac("sha256", secret).update(message).digest("hex"));
  const received = Buffer.from(signature);
  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) {
    return res.status(401).end();
  }

  req.shop = shop;
  next();
};
