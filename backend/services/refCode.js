const crypto = require("crypto");
const Affiliate = require("../models/Affiliate");

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O or 1/I mix-ups

// "Priya Sharma" -> "PRIYASHARMA" + 4 random characters, e.g. "PRIYASHARMAK7Q2".
// Unique across every brand, so a link always points to exactly one affiliate.
async function generateUniqueRefCode(name) {
  const base = String(name).replace(/[^a-zA-Z0-9]/g, "").toUpperCase().slice(0, 10) || "AFF";

  for (let i = 0; i < 10; i++) {
    const suffix = Array.from({ length: 4 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join("");
    const code = `${base}${suffix}`;
    if (!(await Affiliate.exists({ refCode: code }))) return code;
  }
  throw new Error("Could not generate a unique code, please try again");
}

module.exports = { generateUniqueRefCode };
