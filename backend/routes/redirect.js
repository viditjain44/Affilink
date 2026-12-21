const express = require("express");
const router = express.Router();
const Shop = require("../models/Shop");
const Affiliate = require("../models/Affiliate");
const { buildAffiliateLink } = require("../services/affiliateLink");

// GET /r/:refCode - older links that went through this server keep working.
// Forwards to the brand's store with the affiliate's current link.
router.get("/:refCode", async (req, res) => {
  try {
    const refCode = String(req.params.refCode).toUpperCase();
    const affiliate = await Affiliate.findOne({ refCode });
    const shopDoc = affiliate && (await Shop.findOne({ shop: affiliate.shop }).lean());
    if (!shopDoc) return res.status(404).send("This link doesn't exist.");

    // Paused affiliate: still send the visitor to the store, just don't track
    if (affiliate.status !== "ACTIVE") {
      return res.redirect(shopDoc.storeUrl || `https://${shopDoc.shop}`);
    }

    // The app embed in the store counts the click when the shopper lands with ?ref=
    res.redirect(buildAffiliateLink(affiliate, shopDoc));
  } catch (err) {
    console.error("[redirect]", err);
    res.status(500).send("Something went wrong, please try the link again.");
  }
});

module.exports = router;
