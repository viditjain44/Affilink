// Talking to Shopify for a given store
//
// How the app gets access to a store (Shopify "token exchange"):
//  1. The brand opens the app inside Shopify admin. App Bridge gives the page a
//     short-lived ID token that proves which store and staff member it is.
//  2. The page sends that ID token with every request (middleware/shopifySession.js).
//  3. The first time (or when the stored access no longer works) we swap the ID token
//     for an offline access token + refresh token and save them on the Shop.
//  4. Webhooks and background jobs use the saved token; it's refreshed before it expires.

const Shop = require("../models/Shop");

const API_VERSION = process.env.SHOPIFY_API_VERSION || "2026-10";
const TOKEN_URN = "urn:ietf:params:oauth:grant-type:token-exchange";
const ID_TOKEN_URN = "urn:ietf:params:oauth:token-type:id_token";
const OFFLINE_TOKEN_URN = "urn:shopify:params:oauth:token-type:offline-access-token";

// Refresh this long before the access token runs out
const REFRESH_MARGIN_MS = 60 * 1000;

// "brand.myshopify.com" only - anything else is rejected before we use it in a URL
const SHOP_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;
function isValidShopDomain(shop) {
  return typeof shop === "string" && SHOP_RE.test(shop);
}

function appCredentials() {
  const clientId = process.env.SHOPIFY_API_KEY;
  const clientSecret = process.env.SHOPIFY_API_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error("Set SHOPIFY_API_KEY and SHOPIFY_API_SECRET (the app's client ID and secret)");
  }
  return { clientId, clientSecret };
}

// Thrown when Shopify no longer accepts our access for a store (app removed, or the
// refresh token expired). The brand has to open the app again to grant new access.
class ShopAccessError extends Error {
  constructor(message) {
    super(message);
    this.name = "ShopAccessError";
  }
}

async function tokenRequest(shop, params) {
  const res = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(params),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok && Boolean(json.access_token), json };
}

function tokenFields(json) {
  const now = Date.now();
  return {
    accessToken: json.access_token,
    accessTokenExpiresAt: json.expires_in ? new Date(now + json.expires_in * 1000) : null,
    refreshToken: json.refresh_token || null,
    refreshTokenExpiresAt: json.refresh_token_expires_in
      ? new Date(now + json.refresh_token_expires_in * 1000)
      : null,
    scope: json.scope,
  };
}

// Swaps the ID token from App Bridge for an expiring offline access token.
// Returns false when Shopify says the ID token is no longer valid (they only last a minute)
async function exchangeIdToken(shop, idToken) {
  const { clientId, clientSecret } = appCredentials();
  const { ok, status, json } = await tokenRequest(shop, {
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: TOKEN_URN,
    subject_token: idToken,
    subject_token_type: ID_TOKEN_URN,
    requested_token_type: OFFLINE_TOKEN_URN,
    expiring: "1",
  });

  if (!ok) {
    if (status === 400) return false; // stale ID token - the page gets a new one and retries
    throw new Error(`Token exchange failed for ${shop} (${status}): ${JSON.stringify(json)}`);
  }

  await Shop.updateOne(
    { shop },
    { $set: { ...tokenFields(json), uninstalledAt: null } },
    { upsert: true }
  );
  return true;
}

async function refreshAccessToken(shopDoc) {
  const { clientId, clientSecret } = appCredentials();
  const { ok, status, json } = await tokenRequest(shopDoc.shop, {
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: "refresh_token",
    refresh_token: shopDoc.refreshToken,
  });

  if (!ok) {
    if (status === 400 || status === 401) {
      throw new ShopAccessError(`Shopify refused to refresh access for ${shopDoc.shop}`);
    }
    throw new Error(`Token refresh failed for ${shopDoc.shop} (${status})`);
  }

  const fields = tokenFields(json);
  await Shop.updateOne({ shop: shopDoc.shop }, { $set: fields });
  return fields.accessToken;
}

// A working access token for the store, refreshed if it's about to expire
async function getAccessToken(shop) {
  const shopDoc = await Shop.findOne({ shop }).select("+accessToken +refreshToken");
  if (!shopDoc || !shopDoc.accessToken || shopDoc.uninstalledAt) {
    throw new ShopAccessError(`No access to ${shop} - the app isn't installed or needs to be opened again`);
  }

  const expiresAt = shopDoc.accessTokenExpiresAt && shopDoc.accessTokenExpiresAt.getTime();
  if (!expiresAt || expiresAt - REFRESH_MARGIN_MS > Date.now()) {
    return shopDoc.accessToken; // still fresh (or a non-expiring token)
  }

  if (!shopDoc.refreshToken) {
    throw new ShopAccessError(`Access to ${shop} expired and there's no refresh token`);
  }
  return refreshAccessToken(shopDoc);
}

// Whether we hold access that still works or can be refreshed
async function hasUsableAccess(shop) {
  const shopDoc = await Shop.findOne({ shop }).select("+accessToken +refreshToken").lean();
  if (!shopDoc || !shopDoc.accessToken || shopDoc.uninstalledAt) return false;
  const now = Date.now();
  if (!shopDoc.accessTokenExpiresAt || shopDoc.accessTokenExpiresAt.getTime() - REFRESH_MARGIN_MS > now) {
    return true;
  }
  return Boolean(
    shopDoc.refreshToken &&
      (!shopDoc.refreshTokenExpiresAt || shopDoc.refreshTokenExpiresAt.getTime() > now)
  );
}

// Calls the Admin GraphQL API for one store
async function shopifyGraphQL(shop, query, variables = {}) {
  if (!isValidShopDomain(shop)) throw new Error(`Invalid shop domain: ${shop}`);
  const token = await getAccessToken(shop);

  const res = await fetch(`https://${shop}/admin/api/${API_VERSION}/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
    body: JSON.stringify({ query, variables }),
  });

  const json = await res.json().catch(() => ({}));
  if (res.status === 401) {
    throw new ShopAccessError(`Shopify rejected the access token for ${shop}`);
  }
  if (!res.ok) throw new Error(`Shopify API error ${res.status}: ${JSON.stringify(json)}`);
  if (json.errors) throw new Error(`Shopify GraphQL error: ${JSON.stringify(json.errors)}`);
  return json.data;
}

module.exports = {
  API_VERSION,
  ShopAccessError,
  isValidShopDomain,
  exchangeIdToken,
  hasUsableAccess,
  getAccessToken,
  shopifyGraphQL,
};
