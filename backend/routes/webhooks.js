const express = require("express");
const router = express.Router();
const Shop = require("../models/Shop");
const Affiliate = require("../models/Affiliate");
const Click = require("../models/Click");
const Commission = require("../models/Commission");
const Otp = require("../models/Otp");
const verifyShopifyWebhook = require("../middleware/verifyShopifyWebhook");
const { checkFirstOrder } = require("../services/customerHistory");
const {
  round2,
  getOrderBase,
  getRefundBase,
  calculateCommission,
} = require("../services/commissionCalculator");

// Topics and addresses are set in shopify.app.toml (sent to Shopify by `shopify app deploy`).
// Every webhook must have a valid Shopify signature.
router.use(verifyShopifyWebhook);

// Finds which affiliate an order belongs to: tracking link first, then coupon code
async function findAffiliateForOrder(shop, order) {
  const refAttr = (order.note_attributes || []).find((a) => a.name === "affiliate_ref");
  if (refAttr && refAttr.value) {
    const byRef = await Affiliate.findOne({ shop, refCode: String(refAttr.value).toUpperCase() });
    if (byRef) return { affiliate: byRef, source: "LINK" };
  }

  const codes = (order.discount_codes || []).map((d) => String(d.code).toUpperCase());
  if (codes.length) {
    const byCoupon = await Affiliate.findOne({ shop, couponCode: { $in: codes } });
    if (byCoupon) return { affiliate: byCoupon, source: "COUPON" };
  }

  return { affiliate: null, source: null };
}

// POST /webhooks/orders-paid
router.post("/orders-paid", async (req, res) => {
  try {
    const { shop } = req;
    const order = req.shopifyPayload;
    const { affiliate, source } = await findAffiliateForOrder(shop, order);

    if (!affiliate || affiliate.status !== "ACTIVE") {
      return res.status(200).send("No active affiliate on this order");
    }

    // Already handled? (Shopify sometimes sends the same webhook twice)
    if (await Commission.exists({ shop, shopifyOrderId: String(order.id) })) {
      return res.status(200).send("Already recorded");
    }

    const shopDoc = await Shop.findOne({ shop }).lean();
    const newCustomersOnly = Boolean(shopDoc?.settings?.newCustomersOnly);

    const orderBase = getOrderBase(order);
    const customerEmail = (order.email || "").toLowerCase();
    const isSelfReferral = customerEmail && customerEmail === affiliate.email;

    // New vs returning customer. By default this is only shown in the report; with
    // "new customers only" turned on, returning customers earn no commission.
    let firstOrder = { isNew: null, reason: "Not checked" };
    try {
      firstOrder = await checkFirstOrder(shop, order);
    } catch (err) {
      // Only matters when it decides the commission - then Shopify retries the webhook
      if (newCustomersOnly) throw err;
      console.error("[orders-paid] customer check:", err.message);
    }
    const returning = newCustomersOnly && firstOrder.isNew === false;

    let flagReason;
    if (isSelfReferral) flagReason = "Influencer bought with their own link/code";
    else if (newCustomersOnly && firstOrder.isNew === null) {
      flagReason = `Couldn't confirm new customer: ${firstOrder.reason}`;
    }

    await Commission.create({
      shop,
      affiliateId: affiliate._id,
      refCode: affiliate.refCode,
      shopifyOrderId: String(order.id),
      orderName: order.name,
      orderBase,
      currency: order.currency || shopDoc?.currency,
      taxesIncluded: Boolean(order.taxes_included),
      customerEmail,
      source,
      isNewCustomer: firstOrder.isNew,
      commissionRate: affiliate.commissionRate,
      amount: returning ? 0 : calculateCommission(orderBase, affiliate.commissionRate),
      ...(returning
        ? { status: "REVERSED", reversedReason: "Returning customer - no commission" }
        : { flagged: Boolean(flagReason), flagReason }),
    });

    res.status(200).send(returning ? "Returning customer - no commission" : "Commission recorded");
  } catch (err) {
    if (err.code === 11000) return res.status(200).send("Already recorded");
    console.error("[orders-paid]", err);
    res.status(500).send("Error"); // Shopify will retry
  }
});

// POST /webhooks/refunds-create
router.post("/refunds-create", async (req, res) => {
  try {
    const refund = req.shopifyPayload;
    const commission = await Commission.findOne({
      shop: req.shop,
      shopifyOrderId: String(refund.order_id),
    });
    if (!commission) return res.status(200).send("No commission for this order");

    const refundId = String(refund.id);
    if (commission.processedRefundIds.includes(refundId)) {
      return res.status(200).send("Refund already processed");
    }

    commission.processedRefundIds.push(refundId);
    commission.refundedBase = round2(
      commission.refundedBase + getRefundBase(refund, commission.taxesIncluded)
    );

    if (commission.status === "PAID") {
      // Money already sent (older records) - flag it so the brand can adjust manually
      commission.needsReview = true;
      commission.flagReason = "Order refunded after commission was paid";
    } else if (commission.status !== "REVERSED") {
      const remainingBase = Math.max(0, commission.orderBase - commission.refundedBase);
      commission.amount = calculateCommission(remainingBase, commission.commissionRate);
      if (commission.amount === 0) {
        commission.status = "REVERSED";
        commission.reversedReason = "Order fully refunded";
      }
    }

    await commission.save();
    res.status(200).send("Refund processed");
  } catch (err) {
    console.error("[refunds-create]", err);
    res.status(500).send("Error");
  }
});

// POST /webhooks/orders-cancelled
router.post("/orders-cancelled", async (req, res) => {
  try {
    const order = req.shopifyPayload;
    const commission = await Commission.findOne({ shop: req.shop, shopifyOrderId: String(order.id) });
    if (!commission) return res.status(200).send("No commission for this order");

    if (commission.status === "PAID") {
      commission.needsReview = true;
      commission.flagReason = "Order cancelled after commission was paid";
    } else {
      commission.status = "REVERSED";
      commission.reversedReason = "Order cancelled";
    }

    await commission.save();
    res.status(200).send("Cancellation processed");
  } catch (err) {
    console.error("[orders-cancelled]", err);
    res.status(500).send("Error");
  }
});

// POST /webhooks/app-uninstalled - the brand removed the app.
// Access is gone, so drop the tokens. The data stays until Shopify sends shop/redact
// (about 48 hours later), in case the brand reinstalls.
router.post("/app-uninstalled", async (req, res) => {
  try {
    await Shop.updateOne(
      { shop: req.shop },
      {
        $set: { uninstalledAt: new Date() },
        $unset: { accessToken: 1, accessTokenExpiresAt: 1, refreshToken: 1, refreshTokenExpiresAt: 1 },
      }
    );
    res.status(200).send("OK");
  } catch (err) {
    console.error("[app-uninstalled]", err);
    res.status(500).send("Error");
  }
});

// POST /webhooks/compliance - the three privacy webhooks every public app must handle
router.post("/compliance", async (req, res) => {
  const topic = req.get("X-Shopify-Topic");
  const { shop } = req;
  const payload = req.shopifyPayload;

  try {
    if (topic === "customers/data_request") {
      // A customer asked the brand for their data. We hold their email and order
      // number on commissions; log what we have so it can be sent to the brand.
      const email = String(payload.customer?.email || "").toLowerCase();
      const count = email ? await Commission.countDocuments({ shop, customerEmail: email }) : 0;
      console.log(`[compliance] data request for a customer of ${shop}: ${count} commission record(s)`);
    } else if (topic === "customers/redact") {
      // Remove the customer's email from our records (the order stays, anonymous)
      const email = String(payload.customer?.email || "").toLowerCase();
      const orderIds = (payload.orders_to_redact || []).map(String);
      await Commission.updateMany(
        {
          shop,
          $or: [
            ...(email ? [{ customerEmail: email }] : []),
            ...(orderIds.length ? [{ shopifyOrderId: { $in: orderIds } }] : []),
          ],
        },
        { $unset: { customerEmail: 1 } }
      );
    } else if (topic === "shop/redact") {
      // 48 hours after uninstall: delete everything about this store
      const affiliates = await Affiliate.find({ shop }).select("_id").lean();
      await Promise.all([
        Commission.deleteMany({ shop }),
        Click.deleteMany({ shop }),
        Otp.deleteMany({ affiliateId: { $in: affiliates.map((a) => a._id) } }),
      ]);
      await Affiliate.deleteMany({ shop });
      await Shop.deleteOne({ shop });
    }
    res.status(200).send("OK");
  } catch (err) {
    console.error(`[compliance ${topic}]`, err);
    res.status(500).send("Error");
  }
});

module.exports = router;
