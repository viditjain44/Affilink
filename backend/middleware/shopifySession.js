const jwt = require("jsonwebtoken");
const Shop = require("../models/Shop");
const {
  ShopAccessError,
  isValidShopDomain,
  exchangeIdToken,
  hasUsableAccess,
} = require("../config/shopify");
const { syncShopDetails } = require("../services/shopInfo");

// Protects the API used by the admin page inside Shopify.
//
// The page sends "Authorization: Bearer <ID token>" on every request. The ID token is
// signed by Shopify with our client secret and names the store, so a valid one proves
// the request comes from that store's admin. On success:
//   req.shop      "brand.myshopify.com"
//   req.shopDoc   the Shop from the database
//
// A 401 with X-Shopify-Retry-Invalid-Session-Request makes App Bridge fetch a fresh
// ID token and send the request again (ID tokens only last a minute).

const COMPACT_JWS = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

function retry(res, message = "Session expired") {
  res.set("X-Shopify-Retry-Invalid-Session-Request", "1");
  return res.status(401).json({ message });
}

function verifyIdToken(token) {
  if (!token || !COMPACT_JWS.test(token)) return null;
  try {
    const payload = jwt.verify(token, process.env.SHOPIFY_API_SECRET, {
      algorithms: ["HS256"],
      audience: process.env.SHOPIFY_API_KEY,
      clockTolerance: 5,
    });
    const dest = new URL(payload.dest);
    const shop = dest.hostname.toLowerCase();
    if (dest.protocol !== "https:" || !isValidShopDomain(shop)) return null;
    if (payload.iss !== `${dest.origin}/admin`) return null;
    return { shop, payload };
  } catch {
    return null;
  }
}

async function shopifySession(req, res, next) {
  try {
    const header = req.get("authorization") || "";
    const idToken = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    const verified = verifyIdToken(idToken);
    if (!verified) return retry(res);

    const { shop } = verified;

    // First visit after install, or access was lost: get a new access token
    if (!(await hasUsableAccess(shop))) {
      const exchanged = await exchangeIdToken(shop, idToken);
      if (!exchanged) return retry(res);
    }

    let shopDoc = await Shop.findOne({ shop });
    if (!shopDoc.storeUrl || !shopDoc.installedAt) shopDoc = await syncShopDetails(shop);

    req.shop = shop;
    req.shopDoc = shopDoc;
    req.idToken = idToken;
    next();
  } catch (err) {
    next(err);
  }
}

// Put after the admin routes: if Shopify turned down our stored token in the middle of
// a request, forget it so the retry swaps the ID token for a new one
async function handleLostAccess(err, req, res, next) {
  if (!(err instanceof ShopAccessError) || !req.shop) return next(err);
  console.warn(`[session] ${err.message} - asking for a new token`);
  await Shop.updateOne({ shop: req.shop }, { $unset: { accessToken: 1, accessTokenExpiresAt: 1 } });
  return retry(res, "Reconnecting to Shopify, please try again");
}

module.exports = { shopifySession, handleLostAccess, verifyIdToken };
