// One-time move of the data from the single-store version of the app.
//
// Before the Shopify app, all affiliates, clicks and commissions belonged to one store
// (set in .env). This script tags them with that store, so they show up in its admin
// page once the store installs the app, and replaces the old database indexes.
//
// Run once, against the same database as before:
//   npm run migrate -- your-store.myshopify.com            (shows what would change)
//   npm run migrate -- your-store.myshopify.com --apply    (makes the change)
require("dotenv").config();
const mongoose = require("mongoose");
const Shop = require("../models/Shop");
const Affiliate = require("../models/Affiliate");
const Click = require("../models/Click");
const Commission = require("../models/Commission");

const OLD_INDEXES = {
  affiliates: ["email_1", "couponCode_1", "instagramUsername_1"],
  commissions: ["shopifyOrderId_1"],
};

async function dropIfExists(collection, name) {
  const indexes = await collection.indexes();
  if (indexes.some((i) => i.name === name)) {
    await collection.dropIndex(name);
    console.log(`  dropped old index ${collection.collectionName}.${name}`);
  }
}

async function main() {
  const shop = String(process.argv[2] || "").toLowerCase();
  const apply = process.argv.includes("--apply");
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop)) {
    throw new Error("Usage: npm run migrate -- your-store.myshopify.com [--apply]");
  }

  await mongoose.connect(process.env.MONGO_URI);
  const noShop = { shop: { $exists: false } };
  const counts = {
    affiliates: await Affiliate.countDocuments(noShop),
    clicks: await Click.countDocuments(noShop),
    commissions: await Commission.countDocuments(noShop),
  };
  console.log(`Records without a store: ${JSON.stringify(counts)}`);

  if (!apply) {
    console.log(`Dry run - add --apply to tag them with ${shop}`);
    return;
  }

  // Old one-store indexes (email unique across everything) clash with per-store ones
  await dropIfExists(Affiliate.collection, OLD_INDEXES.affiliates[0]);
  await dropIfExists(Affiliate.collection, OLD_INDEXES.affiliates[1]);
  await dropIfExists(Affiliate.collection, OLD_INDEXES.affiliates[2]);
  await dropIfExists(Commission.collection, OLD_INDEXES.commissions[0]);

  for (const [name, Model] of [["affiliates", Affiliate], ["clicks", Click], ["commissions", Commission]]) {
    const result = await Model.collection.updateMany(noShop, { $set: { shop } });
    console.log(`  ${name}: tagged ${result.modifiedCount}`);
  }

  // Settings from the old .env become the store's settings
  const settings = {};
  const n = (v) => (v === undefined || v === "" ? undefined : Number(v));
  if (n(process.env.COMMISSION_HOLD_DAYS) !== undefined) settings["settings.holdDays"] = n(process.env.COMMISSION_HOLD_DAYS);
  if (n(process.env.COUPON_DISCOUNT_PERCENT) !== undefined) settings["settings.couponPercent"] = n(process.env.COUPON_DISCOUNT_PERCENT);
  if (process.env.COMMISSION_NEW_CUSTOMERS_ONLY) settings["settings.newCustomersOnly"] = process.env.COMMISSION_NEW_CUSTOMERS_ONLY === "true";
  if (process.env.STORE_URL) {
    const url = new URL(process.env.STORE_URL);
    settings.storeUrl = url.origin;
    settings["settings.landingPath"] = url.pathname || "/";
  }
  await Shop.updateOne({ shop }, { $set: settings, $setOnInsert: { shop } }, { upsert: true });
  console.log(`  ${shop}: settings copied from .env`);

  for (const Model of [Shop, Affiliate, Click, Commission]) await Model.syncIndexes();
  console.log("Done. Open the app in the store's Shopify admin to connect it.");
}

main()
  .catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
