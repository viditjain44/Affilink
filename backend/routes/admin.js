const express = require("express");
const router = express.Router();
const mongoose = require("mongoose");
const Shop = require("../models/Shop");
const Affiliate = require("../models/Affiliate");
const Click = require("../models/Click");
const Commission = require("../models/Commission");
const { shopifySession, handleLostAccess } = require("../middleware/shopifySession");
const { createAffiliateDiscount, setDiscountActive } = require("../services/shopifyDiscounts");
const { buildAffiliateLink, couponsEnabled, normalizeLandingPath } = require("../services/affiliateLink");
const { generateUniqueRefCode } = require("../services/refCode");
const { normalizeMobile } = require("../services/mobile");
const { round2 } = require("../services/commissionCalculator");

// API for the admin page inside Shopify (views/app.html).
// Every request is for the store in the Shopify session: req.shop / req.shopDoc
router.use(shopifySession);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const isId = (id) => mongoose.isValidObjectId(id);

function shopSummary(shopDoc) {
  return {
    shop: shopDoc.shop,
    brandName: shopDoc.brandName,
    storeUrl: shopDoc.storeUrl,
    currency: shopDoc.currency,
    settings: shopDoc.settings,
  };
}

// Creates the affiliate's discount code in the store (code = their refCode).
// Skipped when the brand runs tracking-only links (discount 0%).
async function ensureDiscount(affiliate, shopDoc) {
  if (!couponsEnabled(shopDoc) || affiliate.couponCode) return;

  const discountId = await createAffiliateDiscount(shopDoc.shop, {
    code: affiliate.refCode,
    title: `Affiliate - ${affiliate.fullName} (${affiliate.refCode})`,
    percent: shopDoc.settings.couponPercent,
  });
  affiliate.couponCode = affiliate.refCode;
  affiliate.shopifyDiscountId = discountId;
  await affiliate.save();
}

function linkResult(affiliate, shopDoc, extra = {}) {
  return {
    id: affiliate._id,
    name: affiliate.fullName,
    email: affiliate.email,
    mobile: affiliate.mobile || null,
    refCode: affiliate.refCode,
    link: buildAffiliateLink(affiliate, shopDoc),
    discountCode: couponsEnabled(shopDoc) ? affiliate.couponCode || null : null,
    discountPercent: couponsEnabled(shopDoc) ? shopDoc.settings.couponPercent : 0,
    commissionRate: affiliate.commissionRate,
    ...extra,
  };
}

// GET /api/admin/me - the store and its settings
router.get("/me", (req, res) => {
  res.json(shopSummary(req.shopDoc));
});

// GET /api/admin/report - totals + one row per affiliate
// "Successful" affiliate = at least one order that wasn't cancelled / fully refunded
router.get("/report", async (req, res, next) => {
  try {
    const { shop, shopDoc } = req;
    const [affiliates, orderStats, clickStats, returningStats] = await Promise.all([
      Affiliate.find({ shop })
        .select("fullName email mobile instagramUsername refCode couponCode commissionRate status payoutDetails createdAt")
        .sort({ createdAt: -1 })
        .lean(),
      Commission.aggregate([
        { $match: { shop, status: { $ne: "REVERSED" } } },
        {
          $group: {
            _id: "$affiliateId",
            orders: { $sum: 1 },
            sales: { $sum: { $subtract: ["$orderBase", "$refundedBase"] } },
            commission: { $sum: "$amount" },
            pending: { $sum: { $cond: [{ $eq: ["$status", "PENDING"] }, "$amount", 0] } },
            approved: { $sum: { $cond: [{ $eq: ["$status", "APPROVED"] }, "$amount", 0] } },
            lastOrderAt: { $max: "$createdAt" },
          },
        },
      ]),
      Click.aggregate([{ $match: { shop } }, { $group: { _id: "$affiliateId", clicks: { $sum: 1 } } }]),
      // Orders from customers who had bought before (left out: cancelled / fully refunded)
      Commission.aggregate([
        {
          $match: {
            shop,
            isNewCustomer: false,
            $or: [{ status: { $ne: "REVERSED" } }, { reversedReason: "Returning customer - no commission" }],
          },
        },
        { $group: { _id: "$affiliateId", count: { $sum: 1 } } },
      ]),
    ]);

    const ordersById = new Map(orderStats.map((s) => [String(s._id), s]));
    const clicksById = new Map(clickStats.map((s) => [String(s._id), s.clicks]));
    const returningById = new Map(returningStats.map((s) => [String(s._id), s.count]));

    const rows = affiliates.map((a) => {
      const o = ordersById.get(String(a._id));
      const clicks = clicksById.get(String(a._id)) || 0;
      const orders = o ? o.orders : 0;
      return {
        id: a._id,
        name: a.fullName,
        email: a.email,
        mobile: a.mobile || null,
        instagramUsername: a.instagramUsername || null,
        refCode: a.refCode,
        discountCode: a.couponCode || null,
        link: buildAffiliateLink(a, shopDoc),
        commissionRate: a.commissionRate,
        status: a.status,
        payoutDetails: a.payoutDetails || {},
        createdAt: a.createdAt,
        clicks,
        orders, // orders that earn commission
        returningCustomerOrders: returningById.get(String(a._id)) || 0,
        conversionRate: clicks ? round2((orders / clicks) * 100) : 0, // %
        sales: round2(o ? o.sales : 0), // product revenue after discounts, excl. tax/shipping
        commission: round2(o ? o.commission : 0),
        pendingCommission: round2(o ? o.pending : 0),
        approvedCommission: round2(o ? o.approved : 0),
        lastOrderAt: o ? o.lastOrderAt : null,
      };
    });

    // Best performers first, then newest
    rows.sort((x, y) => y.orders - x.orders || y.sales - x.sales);

    const sum = (key) => round2(rows.reduce((total, r) => total + r[key], 0));
    res.json({
      currency: shopDoc.currency,
      totals: {
        linksGenerated: rows.length,
        successfulAffiliates: rows.filter((r) => r.orders > 0).length,
        orders: sum("orders"),
        returningCustomerOrders: sum("returningCustomerOrders"),
        clicks: sum("clicks"),
        sales: sum("sales"),
        commission: sum("commission"),
        approvedCommission: sum("approvedCommission"),
      },
      affiliates: rows,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/admin/affiliates - "Generate new link"
// Body: fullName, email, mobile?, instagramUsername?, commissionRate?
// The same email again returns that influencer's existing link.
router.post("/affiliates", async (req, res, next) => {
  try {
    const { shop, shopDoc } = req;
    const fullName = String(req.body?.fullName || "").trim();
    const email = String(req.body?.email || "").trim().toLowerCase();
    const mobileInput = String(req.body?.mobile || "").trim();
    const instagramUsername = String(req.body?.instagramUsername || "").trim().replace(/^@/, "") || undefined;
    const rateInput = req.body?.commissionRate;

    if (!fullName || fullName.length > 80) {
      return res.status(400).json({ message: "Please enter the influencer's name." });
    }
    if (!EMAIL_RE.test(email)) {
      return res.status(400).json({ message: "Please enter a valid email." });
    }
    const mobile = mobileInput ? normalizeMobile(mobileInput) : undefined;
    if (mobileInput && !mobile) {
      return res.status(400).json({
        message: "Please enter a valid mobile number (10 digits for India, or with + and country code).",
      });
    }
    let commissionRate = shopDoc.settings.commissionRate;
    if (rateInput !== undefined && rateInput !== "" && rateInput !== null) {
      commissionRate = Number(rateInput);
      if (!Number.isFinite(commissionRate) || commissionRate < 0 || commissionRate > 100) {
        return res.status(400).json({ message: "Commission must be between 0 and 100%." });
      }
    }

    let affiliate = await Affiliate.findOne({ shop, email });
    const existed = Boolean(affiliate);
    if (!affiliate) {
      affiliate = await Affiliate.create({
        shop,
        fullName,
        email,
        mobile,
        instagramUsername,
        commissionRate,
        refCode: await generateUniqueRefCode(fullName),
      });
    }

    let discountError = null;
    try {
      await ensureDiscount(affiliate, shopDoc);
    } catch (err) {
      if (err.name === "ShopAccessError") throw err;
      console.error("[admin/affiliates] discount:", err.message);
      discountError = `The link works, but the discount code couldn't be created: ${err.message}`;
    }

    res.status(existed ? 200 : 201).json(
      linkResult(affiliate, shopDoc, {
        existed,
        ...(discountError && { discountError }),
      })
    );
  } catch (err) {
    if (err.code === 11000) {
      const field = Object.keys(err.keyPattern || {}).find((k) => k !== "shop") || "field";
      return res.status(409).json({ message: `Another influencer already uses this ${field}.` });
    }
    next(err);
  }
});

// PATCH /api/admin/affiliates/:id - body: status, commissionRate, fullName, mobile
router.patch("/affiliates/:id", async (req, res, next) => {
  try {
    if (!isId(req.params.id)) return res.status(400).json({ message: "Invalid affiliate id" });
    const affiliate = await Affiliate.findOne({ _id: req.params.id, shop: req.shop });
    if (!affiliate) return res.status(404).json({ message: "Influencer not found" });

    const { status, commissionRate, fullName, mobile } = req.body || {};
    if (status !== undefined) {
      if (!["ACTIVE", "PAUSED"].includes(status)) {
        return res.status(400).json({ message: "Status must be ACTIVE or PAUSED." });
      }
      affiliate.status = status;
    }
    if (commissionRate !== undefined) {
      const rate = Number(commissionRate);
      if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
        return res.status(400).json({ message: "Commission must be between 0 and 100%." });
      }
      affiliate.commissionRate = rate; // applies to new orders only
    }
    if (fullName !== undefined) {
      const name = String(fullName).trim();
      if (!name || name.length > 80) return res.status(400).json({ message: "Please enter a name." });
      affiliate.fullName = name;
    }
    if (mobile !== undefined) {
      if (mobile === "" || mobile === null) affiliate.mobile = undefined;
      else {
        const m = normalizeMobile(mobile);
        if (!m) return res.status(400).json({ message: "Please enter a valid mobile number." });
        affiliate.mobile = m;
      }
    }

    // Switch their discount code off/on in the store with them
    let discountError = null;
    if (affiliate.isModified("status") && affiliate.shopifyDiscountId) {
      try {
        await setDiscountActive(req.shop, affiliate.shopifyDiscountId, affiliate.status === "ACTIVE");
      } catch (err) {
        if (err.name === "ShopAccessError") throw err;
        discountError = `Saved, but the discount code couldn't be ${
          affiliate.status === "ACTIVE" ? "turned on" : "turned off"
        }: ${err.message}`;
      }
    }

    await affiliate.save();
    res.json(linkResult(affiliate, req.shopDoc, { status: affiliate.status, ...(discountError && { discountError }) }));
  } catch (err) {
    next(err);
  }
});

// POST /api/admin/affiliates/:id/discount - try creating a missing discount code again
router.post("/affiliates/:id/discount", async (req, res, next) => {
  try {
    if (!isId(req.params.id)) return res.status(400).json({ message: "Invalid affiliate id" });
    const affiliate = await Affiliate.findOne({ _id: req.params.id, shop: req.shop });
    if (!affiliate) return res.status(404).json({ message: "Influencer not found" });
    if (!couponsEnabled(req.shopDoc)) {
      return res.status(400).json({ message: "Discount codes are off (Settings > Customer discount is 0%)." });
    }
    try {
      await ensureDiscount(affiliate, req.shopDoc);
    } catch (err) {
      if (err.name === "ShopAccessError") throw err;
      return res.status(502).json({ message: `Couldn't create the discount code: ${err.message}` });
    }
    res.json(linkResult(affiliate, req.shopDoc));
  } catch (err) {
    next(err);
  }
});

// GET /api/admin/commissions?view=review|all&affiliateId=...
// "review" = commissions held back for a look (self-referral, refund after payment, ...)
router.get("/commissions", async (req, res, next) => {
  try {
    const filter = { shop: req.shop };
    if (req.query.view === "review") filter.$or = [{ flagged: true }, { needsReview: true }];
    if (req.query.affiliateId && isId(req.query.affiliateId)) filter.affiliateId = req.query.affiliateId;

    const commissions = await Commission.find(filter)
      .populate("affiliateId", "fullName refCode")
      .sort({ createdAt: -1 })
      .limit(500)
      .lean();

    res.json(
      commissions.map((c) => ({
        id: c._id,
        affiliate: c.affiliateId ? { id: c.affiliateId._id, name: c.affiliateId.fullName, refCode: c.affiliateId.refCode } : null,
        orderName: c.orderName,
        shopifyOrderId: c.shopifyOrderId,
        orderBase: c.orderBase,
        refundedBase: c.refundedBase,
        currency: c.currency,
        source: c.source,
        isNewCustomer: c.isNewCustomer,
        commissionRate: c.commissionRate,
        amount: c.amount,
        status: c.status,
        flagged: c.flagged,
        needsReview: c.needsReview,
        flagReason: c.flagReason,
        reversedReason: c.reversedReason,
        createdAt: c.createdAt,
        approvedAt: c.approvedAt,
      }))
    );
  } catch (err) {
    next(err);
  }
});

// PATCH /api/admin/commissions/:id/approve - approve now (also clears a flag)
router.patch("/commissions/:id/approve", async (req, res, next) => {
  try {
    if (!isId(req.params.id)) return res.status(400).json({ message: "Invalid commission id" });
    const commission = await Commission.findOneAndUpdate(
      { _id: req.params.id, shop: req.shop, status: "PENDING" },
      { status: "APPROVED", approvedAt: new Date(), flagged: false },
      { returnDocument: "after" }
    );
    if (!commission) return res.status(400).json({ message: "Only pending commissions can be approved." });
    res.json({ id: commission._id, status: commission.status });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/admin/commissions/:id/reverse - cancel a commission (body: { reason })
router.patch("/commissions/:id/reverse", async (req, res, next) => {
  try {
    if (!isId(req.params.id)) return res.status(400).json({ message: "Invalid commission id" });
    const reason = String(req.body?.reason || "").trim().slice(0, 200) || "Reversed by the brand";
    const commission = await Commission.findOneAndUpdate(
      { _id: req.params.id, shop: req.shop, status: { $in: ["PENDING", "APPROVED"] } },
      { status: "REVERSED", reversedReason: reason, flagged: false },
      { returnDocument: "after" }
    );
    if (!commission) {
      return res.status(400).json({ message: "Only pending or approved commissions can be reversed." });
    }
    res.json({ id: commission._id, status: commission.status });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/admin/commissions/:id/resolve - clear "needs review" once handled
router.patch("/commissions/:id/resolve", async (req, res, next) => {
  try {
    if (!isId(req.params.id)) return res.status(400).json({ message: "Invalid commission id" });
    const commission = await Commission.findOneAndUpdate(
      { _id: req.params.id, shop: req.shop },
      { needsReview: false },
      { returnDocument: "after" }
    );
    if (!commission) return res.status(404).json({ message: "Commission not found" });
    res.json({ id: commission._id, needsReview: false });
  } catch (err) {
    next(err);
  }
});

// PUT /api/admin/settings - body: brandName?, commissionRate?, couponPercent?, holdDays?,
// newCustomersOnly?, landingPath?
router.put("/settings", async (req, res, next) => {
  try {
    const shopDoc = await Shop.findOne({ shop: req.shop });
    const body = req.body || {};

    const numberField = (key, min, max, label) => {
      if (body[key] === undefined) return null;
      const n = Number(body[key]);
      if (body[key] === "" || !Number.isFinite(n) || n < min || n > max) {
        return `${label} must be between ${min} and ${max}.`;
      }
      shopDoc.settings[key] = n;
      return null;
    };
    const error =
      numberField("commissionRate", 0, 100, "Default commission") ||
      numberField("couponPercent", 0, 100, "Customer discount") ||
      numberField("holdDays", 0, 365, "Approval wait");
    if (error) return res.status(400).json({ message: error });

    if (body.newCustomersOnly !== undefined) shopDoc.settings.newCustomersOnly = Boolean(body.newCustomersOnly);
    if (body.landingPath !== undefined) shopDoc.settings.landingPath = normalizeLandingPath(body.landingPath);
    if (body.brandName !== undefined) {
      const name = String(body.brandName).trim();
      if (!name || name.length > 60) return res.status(400).json({ message: "Please enter your brand name." });
      shopDoc.brandName = name;
    }

    await shopDoc.save();
    res.json(shopSummary(shopDoc));
  } catch (err) {
    next(err);
  }
});

router.use(handleLostAccess);

module.exports = router;
