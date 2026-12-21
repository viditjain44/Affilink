const { shopifyGraphQL } = require("../config/shopify");

// Every affiliate coupon: open to all buyers (first-time buyers have no Shopify customer
// profile yet, so segment-limited discounts would block them), but one use per customer.
// "New customers only" is enforced on the commission side - see services/customerHistory.js
const ELIGIBILITY = {
  context: { all: "ALL" },
  appliesOncePerCustomer: true,
};

const CREATE_DISCOUNT = `
  mutation CreateAffiliateDiscount($basicCodeDiscount: DiscountCodeBasicInput!) {
    discountCodeBasicCreate(basicCodeDiscount: $basicCodeDiscount) {
      codeDiscountNode { id }
      userErrors { field message }
    }
  }
`;

const UPDATE_DISCOUNT = `
  mutation UpdateAffiliateDiscount($id: ID!, $basicCodeDiscount: DiscountCodeBasicInput!) {
    discountCodeBasicUpdate(id: $id, basicCodeDiscount: $basicCodeDiscount) {
      codeDiscountNode {
        codeDiscount { ... on DiscountCodeBasic { title appliesOncePerCustomer } }
      }
      userErrors { field message }
    }
  }
`;

const SET_ACTIVE = {
  activate: `mutation ($id: ID!) { discountCodeActivate(id: $id) { userErrors { message } } }`,
  deactivate: `mutation ($id: ID!) { discountCodeDeactivate(id: $id) { userErrors { message } } }`,
};

function throwUserErrors(result) {
  if (result.userErrors && result.userErrors.length) {
    throw new Error(result.userErrors.map((e) => e.message).join("; "));
  }
}

// Creates a "% off everything" discount code in the store and returns its id
// (needs the write_discounts access scope)
async function createAffiliateDiscount(shop, { code, title, percent }) {
  const data = await shopifyGraphQL(shop, CREATE_DISCOUNT, {
    basicCodeDiscount: {
      title,
      code,
      startsAt: new Date().toISOString(),
      customerGets: {
        value: { percentage: percent / 100 },
        items: { all: true },
      },
      ...ELIGIBILITY,
    },
  });

  const result = data.discountCodeBasicCreate;
  throwUserErrors(result);
  return result.codeDiscountNode.id;
}

// Brings an existing affiliate coupon in line with the current rules (one use per customer)
async function applyEligibilityRules(shop, discountId) {
  const data = await shopifyGraphQL(shop, UPDATE_DISCOUNT, {
    id: discountId,
    basicCodeDiscount: ELIGIBILITY,
  });

  const result = data.discountCodeBasicUpdate;
  throwUserErrors(result);
  return result.codeDiscountNode.codeDiscount;
}

// Pausing an affiliate switches their code off in the store too, so it can't be used
async function setDiscountActive(shop, discountId, active) {
  const mutation = active ? SET_ACTIVE.activate : SET_ACTIVE.deactivate;
  const data = await shopifyGraphQL(shop, mutation, { id: discountId });
  throwUserErrors(Object.values(data)[0]);
}

module.exports = { createAffiliateDiscount, applyEligibilityRules, setDiscountActive };
