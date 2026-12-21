const express = require("express");
const router = express.Router();
const Affiliate = require("../models/Affiliate");
const Click = require("../models/Click");
const verifyAppProxy = require("../middleware/verifyAppProxy");

// Storefront requests, through Shopify's app proxy (set in shopify.app.toml):
//   brand.com/apps/affilink/click?ref=CODE&path=/products/x  ->  /proxy/click?...
// Sent by the tracking app embed (extensions/affiliate-tracking) when a shopper
// arrives with ?ref=CODE. Same-origin for the shopper, so no CORS is needed.
router.use(verifyAppProxy);

// GET /proxy/click?ref=CODE&path=...&referrer=...
router.get("/click", async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const refCode = String(req.query.ref || "").toUpperCase().slice(0, 40);
    if (!/^[A-Z0-9]{1,40}$/.test(refCode)) return res.status(204).end();

    // Only count clicks for this store's own affiliates
    const affiliate = await Affiliate.findOne({ shop: req.shop, refCode, status: "ACTIVE" }, "_id");
    if (!affiliate) return res.status(204).end();

    await Click.create({
      shop: req.shop,
      affiliateId: affiliate._id,
      refCode,
      ip: req.get("x-forwarded-for")?.split(",")[0].trim() || req.ip,
      userAgent: req.get("user-agent"),
      referrer: String(req.query.referrer || "").slice(0, 500) || undefined,
      landingPath: String(req.query.path || "/").slice(0, 500),
    });
    res.status(204).end();
  } catch (err) {
    console.error("[proxy/click]", err);
    res.status(204).end(); // never bother the shopper with tracking errors
  }
});

module.exports = router;
