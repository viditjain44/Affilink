// Cleans up a mobile number and adds the country code.
// Indian numbers can be typed the usual ways: "98765 43210", "+91-9876543210",
// "09876543210" -> "+919876543210". Other countries need their "+" code, e.g.
// "+1 415 555 0100" -> "+14155550100". Returns null if it doesn't look like a number.
function normalizeMobile(input) {
  const raw = String(input || "").trim();
  if (!raw) return null;
  let digits = raw.replace(/\D/g, "");

  if (raw.startsWith("+")) {
    if (digits.startsWith("91")) return normalizeIndian(digits.slice(2));
    return /^[1-9]\d{6,14}$/.test(digits) ? `+${digits}` : null;
  }
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  return normalizeIndian(digits);
}

function normalizeIndian(digits) {
  return /^[6-9]\d{9}$/.test(digits) ? `+91${digits}` : null;
}

module.exports = { normalizeMobile };
