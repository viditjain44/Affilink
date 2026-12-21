const Shop = require("../models/Shop");
const { shopifyGraphQL } = require("../config/shopify");

const SHOP_DETAILS = `
  query ShopDetails {
    shop { name email currencyCode primaryDomain { url } }
  }
`;

// Copies the store's name, public address and currency from Shopify.
// Runs on first install and again whenever details are missing.
async function syncShopDetails(shop) {
  const data = await shopifyGraphQL(shop, SHOP_DETAILS);
  const s = data.shop;
  const shopDoc = await Shop.findOne({ shop });

  shopDoc.storeUrl = s.primaryDomain?.url || `https://${shop}`;
  shopDoc.currency = s.currencyCode || shopDoc.currency;
  shopDoc.email = s.email || shopDoc.email;
  if (!shopDoc.brandName) shopDoc.brandName = s.name; // keep a name the brand set themselves
  if (!shopDoc.installedAt) shopDoc.installedAt = new Date();
  await shopDoc.save();
  return shopDoc;
}

module.exports = { syncShopDetails };
