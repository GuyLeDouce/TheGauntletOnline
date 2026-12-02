"use strict";

/*
  TEST-ONLY arcade ledger. In-memory, no database, no network, no real value.
  Two fake assets: TEST-CHARM (stand-in for off-chain $CHARM) and arcade credits.
  Every account opens at 0 of both. There is no top-up, no daily reset and no migration
  from any earlier demo balance. The only way to hold test balances is the separately
  identified seeded test account, and only when ARCADE_TEST_SEED=1.
*/

const crypto = require("crypto");
const MawEngine = require("./maw/engine");
const { getMawRules } = require("./maw/config");

const SEED_ACCOUNT_ID = "seed-test-account";
const MAX_REPLAY_KEYS = 300;
const REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;

class ArcadeError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    Object.assign(this, extra);
  }
}

function isEnabled(env = process.env) {
  // Structurally refuses to run next to a live database or when marked production.
  // Fails closed: any sign of a real deployment (database, live Discord or wallet credentials, production
  // flags) keeps the test ledger off even if ARCADE_TEST_EXCHANGE is set by mistake.
  const live = ["DATABASE_URL", "DATABASE_URL_LEADERBOARD", "DISCORD_CLIENT_SECRET", "ALCHEMY_API_KEY", "ADMIN_SECRET"].some((k) => env[k]);
  return env.ARCADE_TEST_EXCHANGE === "1" && !live && env.ARCADE_PRODUCTION !== "1" && env.NODE_ENV !== "production";
}

function torontoDay(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

function createLedger(env = process.env, { draw } = {}) {
  const enabled = isEnabled(env);
  const accounts = new Map();
  const entries = [];
  const rules = getMawRules(env);
  const rate = Number.isSafeInteger(Number(env.ARCADE_TEST_RATE_CREDITS_PER_CHARM)) && Number(env.ARCADE_TEST_RATE_CREDITS_PER_CHARM) > 0
    ? Number(env.ARCADE_TEST_RATE_CREDITS_PER_CHARM)
    : null;
  const seedEnabled = enabled && env.ARCADE_TEST_SEED === "1";
  const seedCharm = Number.isSafeInteger(Number(env.ARCADE_TEST_SEED_CHARM)) && Number(env.ARCADE_TEST_SEED_CHARM) >= 0
    ? Number(env.ARCADE_TEST_SEED_CHARM)
    : 1000;

  function newAccount(id, kind, label) {
    const account = {
      id,
      kind,
      label,
      createdAt: Date.now(),
      testCharm: 0,
      credits: 0,
      limit: null, // user-set cap on TEST-CHARM converted to credits per Toronto day
      converted: { day: torontoDay(), amount: 0 },
      maw: freshMaw(),
      replay: new Map()
    };
    accounts.set(id, account);
    return account;
  }

  function freshMaw() {
    return { bet: rules.defaultBet, free: 0, last: 0, bonusTotal: 0, charges: {}, revision: 0, portalWaves: 0, roundPaid: 0 };
  }

  function record(account, type, asset, delta, ref = {}) {
    const key = asset === "credits" ? "credits" : "testCharm";
    if (account[key] + delta < 0) throw new ArcadeError(409, "insufficient_balance", "Insufficient balance.");
    account[key] += delta;
    entries.push({
      id: crypto.randomUUID(),
      at: new Date().toISOString(),
      accountId: account.id,
      type,
      asset: asset === "credits" ? "ARCADE-CREDITS" : "TEST-CHARM",
      delta,
      balanceAfter: account[key],
      ref
    });
  }

  if (seedEnabled) {
    const seed = newAccount(SEED_ACCOUNT_ID, "seeded-test", "SEEDED TEST ACCOUNT");
    if (seedCharm > 0) record(seed, "seed", "testCharm", seedCharm, { note: "explicit test seed; not a default grant" });
  }

  function requireEnabled() {
    if (!enabled) throw new ArcadeError(404, "disabled", "Test arcade is not enabled on this server.");
  }

  function sessionAccount(accountId) {
    requireEnabled();
    if (accountId && accounts.has(accountId)) return accounts.get(accountId);
    const id = `t-${crypto.randomBytes(16).toString("hex")}`;
    return newAccount(id, "test-session", `Test player ${id.slice(2, 8)}`);
  }

  function seedAccount() {
    requireEnabled();
    if (!seedEnabled) throw new ArcadeError(403, "seed_disabled", "No seeded test account is configured.");
    return accounts.get(SEED_ACCOUNT_ID);
  }

  function status() {
    return {
      enabled,
      mode: "TEST ONLY",
      realValue: false,
      assets: { credits: "ARCADE-CREDITS", charm: "TEST-CHARM" },
      conversion: { enabled: enabled && rate !== null, creditsPerCharm: rate, provisional: true, feePercent: 0, feeConfigured: false },
      seedAvailable: seedEnabled,
      mawRules: rules
    };
  }

  function view(account) {
    return {
      id: account.id.slice(0, 10),
      label: account.label,
      kind: account.kind,
      balances: { credits: account.credits, testCharm: account.testCharm },
      limit: account.limit,
      convertedToday: account.converted.day === torontoDay() ? account.converted.amount : 0
    };
  }

  function replayed(account, requestId, fingerprint) {
    if (!REQUEST_ID.test(String(requestId || ""))) throw new ArcadeError(400, "bad_request_id", "A valid request id is required.");
    const hit = account.replay.get(requestId);
    if (!hit) return null;
    if (hit.fingerprint !== fingerprint) throw new ArcadeError(409, "request_reuse", "That request id was already used for a different request.");
    return hit.response;
  }

  function remember(account, requestId, fingerprint, response) {
    account.replay.set(requestId, { fingerprint, response });
    if (account.replay.size > MAX_REPLAY_KEYS) account.replay.delete(account.replay.keys().next().value);
    return response;
  }

  function exchange(account, { requestId, direction, amount }) {
    requireEnabled();
    const fingerprint = `${direction}:${amount}`;
    const prior = replayed(account, requestId, fingerprint);
    if (prior) return { ...prior, replayed: true };
    if (rate === null) throw new ArcadeError(409, "conversion_disabled", "Conversion is disabled until a rate is configured.");
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new ArcadeError(400, "bad_amount", "Enter a whole number above zero.");
    if (!["buy-credits", "sell-credits"].includes(direction)) throw new ArcadeError(400, "bad_direction", "Unknown direction.");
    const ref = { requestId, rate, provisional: true };
    if (direction === "buy-credits") {
      const today = torontoDay();
      if (account.converted.day !== today) account.converted = { day: today, amount: 0 };
      if (account.limit !== null && account.converted.amount + amount > account.limit) {
        throw new ArcadeError(409, "limit_reached", `That would pass your own daily limit of ${account.limit} TEST-CHARM.`);
      }
      if (account.testCharm < amount) throw new ArcadeError(409, "insufficient_balance", "Not enough TEST-CHARM.");
      record(account, "exchange_buy", "testCharm", -amount, ref);
      record(account, "exchange_buy", "credits", amount * rate, ref);
      account.converted.amount += amount;
    } else {
      // amount is in credits; only whole TEST-CHARM units are returned
      if (amount % rate !== 0) throw new ArcadeError(400, "not_whole_unit", `Sell in multiples of ${rate} credits.`);
      if (account.credits < amount) throw new ArcadeError(409, "insufficient_balance", "Not enough arcade credits.");
      record(account, "exchange_sell", "credits", -amount, ref);
      record(account, "exchange_sell", "testCharm", amount / rate, ref);
    }
    return remember(account, requestId, fingerprint, { ok: true, account: view(account) });
  }

  function setLimit(account, limit) {
    requireEnabled();
    if (limit !== null && (!Number.isSafeInteger(limit) || limit < 0)) throw new ArcadeError(400, "bad_limit", "Limit must be a whole number or empty.");
    // Lowering applies at once. Raising or removing a limit is refused while a lower one is in force
    // for the rest of the Toronto day, so a limit cannot be undone mid-session.
    if (account.limit !== null && (limit === null || limit > account.limit) && account.converted.day === torontoDay() && account.converted.amount > 0) {
      throw new ArcadeError(409, "limit_locked", "A limit can only be raised after midnight Toronto time once you have used the exchange today.");
    }
    account.limit = limit;
    return view(account);
  }

  function ledger(account, limit = 50) {
    return entries.filter((e) => e.accountId === account.id).slice(-Math.min(200, limit)).reverse();
  }

  // ---- Enter the Maw (TEST) ----

  function mawPublic(account) {
    const s = account.maw;
    return {
      balance: account.credits,
      bet: s.bet,
      free: s.free,
      last: s.last,
      bonusTotal: s.bonusTotal,
      charges: s.charges,
      revision: s.revision,
      portalWaves: s.portalWaves
    };
  }

  function mawSession(account) {
    requireEnabled();
    return { name: account.label, day: torontoDay(), rules, state: mawPublic(account), account: view(account) };
  }

  function mawError(account, status, code, message) {
    return new ArcadeError(status, code, message, { state: mawPublic(account), rules });
  }

  function mawSpin(account, body) {
    requireEnabled();
    const requestId = body?.request;
    const fingerprint = JSON.stringify([!!body?.portalOnly, !!body?.buyFrenzy, body?.bet, body?.buyMultiple]);
    const prior = replayed(account, requestId, fingerprint);
    if (prior) return prior;
    const s = account.maw;
    if (body.revision !== s.revision) throw mawError(account, 409, "stale", "Your game state changed. It has been refreshed.");
    const rng = draw || ((n) => crypto.randomInt(n));
    const ext = rules.extendedLadder;
    let packet;
    if (s.free > 0) {
      if (!body.portalOnly || body.buyFrenzy) throw mawError(account, 409, "frenzy_active", "Finish the Feeding Frenzy first.");
      const bet = s.bet;
      const result = MawEngine.spin(bet, true, rng, 0, s.portalWaves, s.roundPaid, ext);
      const spinId = crypto.randomUUID();
      if (result.totalWin > 0) record(account, "maw_win", "credits", result.totalWin, { spinId, free: true });
      s.free = result.maxWinHit ? 0 : s.free - 1 + result.freeAward;
      s.bonusTotal += result.totalWin;
      s.last = result.totalWin;
      s.portalWaves += result.waves.length;
      s.roundPaid = result.roundPayout;
      if (s.free === 0) { s.portalWaves = 0; s.roundPaid = 0; }
      packet = { bet, result, free: true, priorCharge: 0 };
    } else {
      if (body.portalOnly) throw mawError(account, 409, "no_frenzy", "There is no bonus to play.");
      const bet = body.bet;
      if (!rules.bets.includes(bet)) throw mawError(account, 400, "bad_bet", "That bet is not available.");
      const spinId = crypto.randomUUID();
      if (body.buyFrenzy) {
        if (rules.buyMultiple === null || body.buyMultiple !== rules.buyMultiple) throw mawError(account, 409, "buy_quote_changed", "The Feeding Frenzy price changed. Try again.");
        const cost = rules.buyMultiple * bet;
        if (account.credits < cost) throw mawError(account, 402, "insufficient_credits", "Not enough arcade credits. Open the test wallet to convert TEST-CHARM.");
        record(account, "maw_frenzy_buy", "credits", -cost, { spinId, bet });
        let result;
        do { result = MawEngine.spin(bet, false, rng, 0, 0, 0, ext); }
        while (result.wins.length || result.scatterCount || result.charged);
        result.freeAward = 3;
        s.bet = bet; s.free = 3; s.bonusTotal = 0; s.portalWaves = 0; s.roundPaid = 0; s.last = 0;
        packet = { bet, result, free: false, priorCharge: s.charges[bet] || 0 };
      } else {
        if (account.credits < bet) throw mawError(account, 402, "insufficient_credits", "Not enough arcade credits. Open the test wallet to convert TEST-CHARM.");
        record(account, "maw_bet", "credits", -bet, { spinId });
        const priorCharge = s.charges[bet] || 0;
        const result = MawEngine.spin(bet, false, rng, priorCharge, 0, 0, ext);
        if (result.totalWin > 0) record(account, "maw_win", "credits", result.totalWin, { spinId });
        s.charges[bet] = result.nextCharge;
        s.bet = bet;
        s.last = result.totalWin;
        s.bonusTotal = 0;
        if (result.freeAward) { s.free = result.freeAward; s.portalWaves = result.waves.length; s.roundPaid = result.totalWin; }
        else { s.portalWaves = 0; s.roundPaid = 0; }
        packet = { bet, result, free: false, priorCharge };
      }
    }
    s.revision += 1;
    packet.rules = rules;
    packet.state = mawPublic(account);
    packet.day = torontoDay();
    return remember(account, requestId, fingerprint, packet);
  }

  return { enabled, status, sessionAccount, seedAccount, view, exchange, setLimit, ledger, mawSession, mawSpin, entries, accounts, rules };
}

module.exports = { createLedger, ArcadeError, isEnabled, SEED_ACCOUNT_ID, torontoDay };
