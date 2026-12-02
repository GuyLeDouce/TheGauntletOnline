"use strict";

// PROVISIONAL TEST CONFIGURATION for the isolated preview only.
// Values below mirror the defaults visible in the public Enter the Maw client
// (bets, 20x buy, extended ladder). The original live server's authoritative rules
// were not accessible, so none of these are confirmed as the live game's settings.
function intList(value, fallback) {
  if (!value) return fallback;
  const list = String(value).split(",").map((n) => Number(n.trim()));
  return list.every((n) => Number.isSafeInteger(n) && n > 0 && n % 5 === 0) ? list : fallback;
}

function getMawRules(env = process.env) {
  const buy = env.ARCADE_TEST_MAW_BUY_MULTIPLE;
  return {
    extendedLadder: env.ARCADE_TEST_MAW_EXTENDED_LADDER !== "0",
    bets: intList(env.ARCADE_TEST_MAW_BETS, [5, 10, 25, 50, 100, 250, 500, 1000]),
    buyMultiple: buy === "off" ? null : Number.isSafeInteger(Number(buy)) && Number(buy) > 0 ? Number(buy) : 20,
    defaultBet: 25
  };
}

// Owner-specified conversion: 1 CHARM = 1 Maw credit, both directions. Used by the
// isolated test ledger only; real exchange stays disabled in production.
const CREDITS_PER_CHARM = 1;

module.exports = { getMawRules, CREDITS_PER_CHARM };
