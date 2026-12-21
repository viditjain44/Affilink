# Affilink

A Shopify app for influencer marketing. Brands install it, generate a link and discount
code for each influencer, and see clicks, orders and commission per influencer inside
their Shopify admin. Influencers see their own numbers on a separate website (coming
later; `backend/public/profile.html` does this for now).

## How it fits together

| Part | Where | What it does |
|---|---|---|
| Admin page | `backend/views/app.html` | Opens inside Shopify admin: Influencers, Review, Settings |
| API + webhooks | `backend/` (Express + MongoDB) | Admin API, order/refund webhooks, click tracking, influencer login |
| Tracking | `extensions/affiliate-tracking/` | App embed the brand switches on in their theme; counts clicks, tags the cart |
| App config | `shopify.app.toml` | Scopes, webhooks, app proxy; sent to Shopify with `npm run deploy` |

Flow: influencer shares link → shopper lands on the store with `?ref=CODE` → the app
embed counts the click (through the app proxy `/apps/affilink/click`) and tags the cart →
order is paid → the `orders/paid` webhook creates a commission → it's approved after the
brand's approval wait. Refunds and cancellations reduce or reverse it.

## First-time setup

1. **Shopify Partner account + development store** (free): https://partners.shopify.com
2. **Create the app** in the Dev Dashboard and copy its **client ID** into
   `shopify.app.toml` (`client_id = ...`).
3. **Install tools** (Node 20+):
   ```
   npm install
   ```
   This installs the Shopify CLI and the backend's packages.
4. **Backend settings:** copy `backend/.env.example` to `backend/.env` and fill in at least
   `MONGO_URI` and `JWT_SECRET`.
5. **Run it on your development store:**
   ```
   npm run dev
   ```
   The CLI logs you in, starts the backend, opens a tunnel and gives you a link to install
   the app on the development store.
6. In the store: **Online Store > Themes > Customize > App embeds** → switch on
   **Affiliate tracking** → Save. (The app's Settings page has a button for this.)

## Deploying

1. Host `backend/` (e.g. Vercel). Set the environment variables from `backend/.env.example`,
   including `SHOPIFY_API_KEY` and `SHOPIFY_API_SECRET` (shown by `npx shopify app env show`).
2. Replace every `YOUR-APP-URL` in `shopify.app.toml` with the hosted address.
3. `npm run deploy` - sends the configuration, webhooks and theme extension to Shopify.

## Moving the existing Xtovia data

The data from the one-store version has no store attached. After Xtovia installs the app,
run once from `backend/` (with the old values in `.env`):

```
npm run migrate -- xtovia-store.myshopify.com           # shows what would change
npm run migrate -- xtovia-store.myshopify.com --apply   # makes the change
```

Then remove the old `affiliate-tracking` snippet from Xtovia's theme (the app embed
replaces it), so clicks aren't counted twice.

## Tests

```
cd backend && npm test
```
