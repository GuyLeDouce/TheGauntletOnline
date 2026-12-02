"use strict";

/*
  Enter the Maw PRACTICE mode (the only Maw mode available in production).
  No wallet, no balance, no credits, no CHARM, no prizes, no persistence, no accounts.
  Each call runs the public client engine once and returns the outcome. The only state
  is what the browser sends back (free spins left, portal wave count, core charge) and it is
  clamped here. Outcomes are expressed in "practice points", a unit with no value.
  Bets, ladder and other rules are the client's published defaults and are NOT confirmed as the
  original live game's settings.
*/

const nodeCrypto = require("crypto");
const MawEngine = require("./maw/engine");
const { getMawRules } = require("./maw/config");

const PRACTICE_RULES = Object.freeze({ ...getMawRules({}), buyMultiple: null });
const MAX_FREE = 60;

class PracticeError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function int(value, min, max, fallback = 0) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : fallback;
}

function practiceSpin(body, draw) {
  if (!body || typeof body !== "object") throw new PracticeError(400, "Invalid request.");
  if (body.buyFrenzy) throw new PracticeError(409, "Buying the Feeding Frenzy is not available in practice.");
  const rules = PRACTICE_RULES;
  const input = body.state && typeof body.state === "object" ? body.state : {};
  const free = int(input.free, 0, MAX_FREE);
  // Node crypto, not the engine default: older Node runtimes have no global WebCrypto.
  const rng = draw || ((n) => nodeCrypto.randomInt(n));
  const ext = rules.extendedLadder;
  const next = { balance: 0, bet: rules.defaultBet, free: 0, last: 0, bonusTotal: 0, charges: {}, revision: int(input.revision, 0, 1e9) + 1, portalWaves: 0, roundPaid: 0 };
  let packet;
  if (free > 0) {
    if (!body.portalOnly) throw new PracticeError(409, "Finish the Feeding Frenzy first.");
    const bet = int(input.bet, 5, 1000, 0);
    if (!rules.bets.includes(bet)) throw new PracticeError(400, "That bet is not available.");
    const portalWaves = int(input.portalWaves, 0, 10000);
    const roundPaid = Math.min(Math.max(Number(input.roundPaid) || 0, 0), MawEngine.MAX_WIN * bet);
    const result = MawEngine.spin(bet, true, rng, 0, portalWaves, roundPaid, ext);
    const remaining = result.maxWinHit ? 0 : free - 1 + result.freeAward;
    next.bet = bet; next.free = remaining; next.last = result.totalWin;
    next.bonusTotal = int(input.bonusTotal, 0, 1e12, 0) + result.totalWin;
    next.portalWaves = remaining ? portalWaves + result.waves.length : 0;
    next.roundPaid = remaining ? result.roundPayout : 0;
    next.charges = sanitizeCharges(input.charges, rules);
    packet = { bet, result, free: true, priorCharge: 0 };
  } else {
    if (body.portalOnly) throw new PracticeError(409, "There is no bonus to play.");
    const bet = Number(body.bet);
    if (!rules.bets.includes(bet)) throw new PracticeError(400, "That bet is not available.");
    const charges = sanitizeCharges(input.charges, rules);
    const priorCharge = charges[bet] || 0;
    const result = MawEngine.spin(bet, false, rng, priorCharge, 0, 0, ext);
    charges[bet] = result.nextCharge;
    next.bet = bet; next.charges = charges; next.last = result.totalWin;
    if (result.freeAward) { next.free = result.freeAward; next.portalWaves = result.waves.length; next.roundPaid = result.totalWin; }
    packet = { bet, result, free: false, priorCharge };
  }
  packet.rules = rules;
  packet.state = next;
  packet.practice = true;
  return packet;
}

function sanitizeCharges(raw, rules) {
  const out = {};
  for (const bet of rules.bets) out[bet] = int(raw && raw[bet], 0, 2, 0);
  return out;
}

module.exports = { practiceSpin, PracticeError, PRACTICE_RULES };
