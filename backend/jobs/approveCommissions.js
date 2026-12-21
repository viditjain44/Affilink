const cron = require("node-cron");
const Shop = require("../models/Shop");
const Commission = require("../models/Commission");

// Approves pending commissions once each brand's return window (Settings > Approval wait)
// has passed. Flagged ones stay pending until the brand reviews them.
async function approveDueCommissions() {
  const shops = await Shop.find({ uninstalledAt: null }).select("shop settings.holdDays").lean();
  let approved = 0;

  for (const s of shops) {
    const holdDays = Number(s.settings?.holdDays ?? 7);
    const cutoff = new Date(Date.now() - holdDays * 24 * 60 * 60 * 1000);
    const result = await Commission.updateMany(
      { shop: s.shop, status: "PENDING", flagged: false, needsReview: false, createdAt: { $lte: cutoff } },
      { status: "APPROVED", approvedAt: new Date() }
    );
    approved += result.modifiedCount;
  }

  if (approved) console.log(`[approveCommissions] Approved ${approved} commission(s)`);
  return approved;
}

// Runs every day at 02:00 (local server only - on Vercel, vercel.json schedules
// /api/cron/approve-commissions instead)
function startApproveCommissionsJob() {
  cron.schedule("0 2 * * *", () => {
    approveDueCommissions().catch((err) => console.error("[approveCommissions]", err));
  });
}

module.exports = { startApproveCommissionsJob, approveDueCommissions };
