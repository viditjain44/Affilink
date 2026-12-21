const mongoose = require("mongoose");

// One row per store that installed the app
const ShopSchema = new mongoose.Schema(
  {
    // "brand-name.myshopify.com" - the store's permanent Shopify domain
    shop: { type: String, required: true, unique: true, lowercase: true, trim: true },

    // Shown to influencers (login page, emails). Filled from Shopify on install,
    // the brand can change it in Settings
    brandName: { type: String, trim: true },
    // Lower-case brand name, used to find the brand when an influencer logs in
    brandKey: { type: String, trim: true, index: true },

    // From Shopify: the store's public address (custom domain if it has one) and currency
    storeUrl: { type: String, trim: true }, // e.g. https://xtovia.com
    currency: { type: String, default: "INR" },
    email: { type: String, lowercase: true, trim: true },

    // Access to the store's Admin API (expiring offline token + refresh token).
    // Never sent to the browser.
    accessToken: { type: String, select: false },
    accessTokenExpiresAt: { type: Date },
    refreshToken: { type: String, select: false },
    refreshTokenExpiresAt: { type: Date },
    scope: { type: String },

    installedAt: { type: Date },
    uninstalledAt: { type: Date, default: null }, // set when the brand removes the app

    // The brand's own rules (Settings page in the app)
    settings: {
      // Default commission % for new influencers (each one can be changed later)
      commissionRate: { type: Number, default: 10, min: 0, max: 100 },
      // Discount customers get with an influencer's code (0 = tracking only, no codes)
      couponPercent: { type: Number, default: 10, min: 0, max: 100 },
      // Days a commission stays "pending" before it's approved (the return window)
      holdDays: { type: Number, default: 7, min: 0, max: 365 },
      // true = commission only on a customer's first-ever order
      newCustomersOnly: { type: Boolean, default: false },
      // Page influencer links open, e.g. "/products/hair-revival-system" ("/" = home page)
      landingPath: { type: String, default: "/", trim: true },
    },
  },
  { timestamps: true }
);

ShopSchema.pre("save", function () {
  if (this.isModified("brandName")) {
    this.brandKey = this.brandName ? this.brandName.trim().toLowerCase() : undefined;
  }
});

ShopSchema.virtual("isInstalled").get(function () {
  return !this.uninstalledAt;
});

module.exports = mongoose.model("Shop", ShopSchema);
