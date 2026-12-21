// The link an affiliate shares - it points straight at the brand's store.
// Shoppers land on the brand's chosen page (Settings > Landing page).
//
// Tracking only (discount set to 0%):
//   https://brand.com/products/x?ref=CODE
//   The app embed in the store's theme counts the click and remembers the affiliate,
//   so the order is credited to them even if they buy days later.
// With a discount code:
//   https://brand.com/discount/CODE?redirect=/products/x?ref=CODE
//   Shopify saves the code in the shopper's session (applied automatically at checkout)
//   and then opens the landing page.

function couponsEnabled(shopDoc) {
  return Number(shopDoc?.settings?.couponPercent) > 0;
}

function normalizeLandingPath(path) {
  let p = String(path || "/").trim();
  try {
    // Accept a full URL pasted by the brand, keep only the path on their store
    if (/^https?:\/\//i.test(p)) p = new URL(p).pathname;
  } catch {
    p = "/";
  }
  if (!p.startsWith("/")) p = `/${p}`;
  return p.replace(/[?#].*$/, "") || "/";
}

function buildAffiliateLink(affiliate, shopDoc) {
  const origin = new URL(shopDoc.storeUrl || `https://${shopDoc.shop}`).origin;
  const ref = encodeURIComponent(affiliate.refCode);
  const landingPath = normalizeLandingPath(shopDoc.settings?.landingPath);

  if (couponsEnabled(shopDoc) && affiliate.couponCode) {
    const code = encodeURIComponent(affiliate.couponCode);
    return `${origin}/discount/${code}?redirect=${landingPath}?ref=${ref}`;
  }
  return `${origin}${landingPath}?ref=${ref}`;
}

module.exports = { buildAffiliateLink, couponsEnabled, normalizeLandingPath };
