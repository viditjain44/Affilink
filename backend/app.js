require("dotenv").config();

// The Express app, without starting a server:
//  - on Vercel this file is the entry point (it must export the app)
//  - locally, server.js imports it and listens on a port
const fs = require("fs");
const path = require("path");
const express = require("express");
const cors = require("cors");

const { connectDB } = require("./config/db");
const { isValidShopDomain } = require("./config/shopify");
const webhooksRouter = require("./routes/webhooks");
const adminRouter = require("./routes/admin");
const proxyRouter = require("./routes/proxy");
const authRouter = require("./routes/auth");
const creatorRouter = require("./routes/creator");
const redirectRouter = require("./routes/redirect");
const cronRouter = require("./routes/cron");

const REQUIRED_ENV = ["MONGO_URI", "JWT_SECRET", "SHOPIFY_API_KEY", "SHOPIFY_API_SECRET"];
const missingEnv = () => REQUIRED_ENV.filter((key) => !process.env[key]);

const app = express();

// Real visitor IPs when hosted behind a proxy (Vercel, Render etc.)
app.set("trust proxy", 1);

// ---------- Admin page inside Shopify ----------
// Shopify opens the app's URL in an iframe inside the brand's admin. The page is
// views/app.html with the app's client ID filled in (App Bridge needs it).
const APP_HTML = fs.readFileSync(path.join(__dirname, "views", "app.html"), "utf8");

function sendAdminPage(req, res) {
  const shop = String(req.query.shop || "").toLowerCase();
  // Only Shopify admin may frame the page
  const ancestors = ["https://admin.shopify.com"];
  if (isValidShopDomain(shop)) ancestors.push(`https://${shop}`);
  res.set("Content-Security-Policy", `frame-ancestors ${ancestors.join(" ")};`);
  res.set("Cache-Control", "no-store");
  res.type("html").send(APP_HTML.replace(/%SHOPIFY_API_KEY%/g, process.env.SHOPIFY_API_KEY || ""));
}

app.get(["/", "/app", "/app/*splat"], sendAdminPage);

// Influencer profile page (public/profile.html) - until the separate influencer website
// is ready. On Vercel the public/ folder is served by its CDN and this line is ignored.
app.use(express.static(path.join(__dirname, "public"), { extensions: ["html"], index: false }));

app.get("/health", (req, res) => {
  res.send("Affilink API is running");
});

// Everything below needs the settings and the database - answer with a clear
// error instead of crashing when either is missing
app.use(async (req, res, next) => {
  const missing = missingEnv();
  if (missing.length) {
    console.error(`Missing required environment variables: ${missing.join(", ")}`);
    return res.status(500).json({ message: "Server is not configured" });
  }
  try {
    await connectDB();
    next();
  } catch (err) {
    console.error("MongoDB connection error:", err.message);
    res.status(503).json({ message: "Database unavailable, please try again shortly" });
  }
});

// Shopify webhooks need the RAW body to verify their signature,
// so they are mounted BEFORE express.json()
app.use("/webhooks", express.raw({ type: "application/json", limit: "2mb" }), webhooksRouter);

// Storefront click tracking through Shopify's app proxy
app.use("/proxy", proxyRouter);

app.use(express.json());

// Admin page API - authenticated with the Shopify session (same origin as the page)
app.use("/api/admin", adminRouter);

// Influencer login and profile API - called from the influencer website
const creatorOrigins = (process.env.CREATOR_SITE_URL || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const creatorCors = cors({ origin: creatorOrigins.length ? creatorOrigins : false });
app.use("/api/auth", creatorCors, authRouter);
app.use("/api/creator", creatorCors, creatorRouter);

app.use("/api/cron", cronRouter); // daily jobs, called by Vercel Cron
app.use("/r", redirectRouter); // older backend-hosted links keep working

app.use((req, res) => {
  res.status(404).json({ message: "Not found" });
});

// Last-resort error handler, so one bad request never takes the function down
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ message: "Server error" });
});

module.exports = app;
