const mongoose = require("mongoose");

// An influencer working with one brand. The same person working with two brands
// has two rows (one per shop), each with its own link, code and commission rate.
const AffiliateSchema = new mongoose.Schema(
  {
    shop: { type: String, required: true, lowercase: true, index: true }, // "brand.myshopify.com"

    fullName: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true },
    // Saved with country code, e.g. "+919876543210" (optional)
    mobile: { type: String, trim: true },
    instagramUsername: { type: String, trim: true },

    // Login with password (older accounts; new ones log in with an email code)
    passwordHash: { type: String, select: false },

    // Tracking: refCode is unique across ALL brands, so a link or click can always
    // be matched to exactly one affiliate
    refCode: { type: String, required: true, unique: true, uppercase: true, trim: true },
    couponCode: { type: String, uppercase: true, trim: true }, // set when the discount is created
    shopifyDiscountId: { type: String },

    commissionRate: { type: Number, default: 10, min: 0, max: 100 }, // percent

    // Where the brand sends their money (the brand pays outside the app)
    payoutDetails: {
      upiId: { type: String, trim: true },
      accountHolderName: { type: String, trim: true },
      accountNumber: { type: String, trim: true },
      ifsc: { type: String, trim: true, uppercase: true },
    },

    status: { type: String, enum: ["ACTIVE", "PAUSED"], default: "ACTIVE" },
    lastLoginAt: { type: Date },
  },
  { timestamps: true }
);

// One affiliate per email per brand
AffiliateSchema.index({ shop: 1, email: 1 }, { unique: true });
// Discount codes are unique within a store
AffiliateSchema.index(
  { shop: 1, couponCode: 1 },
  { unique: true, partialFilterExpression: { couponCode: { $type: "string" } } }
);
AffiliateSchema.index(
  { shop: 1, instagramUsername: 1 },
  { unique: true, partialFilterExpression: { instagramUsername: { $type: "string" } } }
);

module.exports = mongoose.model("Affiliate", AffiliateSchema);
