"use strict";

const { createLedger, ArcadeError } = require("./test-ledger");
const { practiceSpin, PracticeError } = require("./practice");

const COOKIE = "ugly_test_acct";
const ledger = createLedger();

function readCookie(req) {
  const match = String(req.headers.cookie || "").match(new RegExp(`(?:^|; )${COOKIE}=([^;]+)`));
  return match ? match[1] : "";
}

function cookieHeader(req, value, clear = false) {
  const secure = (req.headers["x-forwarded-proto"] || "").includes("https") ? "; Secure" : "";
  return `${COOKIE}=${clear ? "" : value}; Path=/; HttpOnly; SameSite=Lax${secure}${clear ? "; Max-Age=0" : "; Max-Age=86400"}`;
}

function reply(res, status, body, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(JSON.stringify(body));
}

// Returns true when the request was handled.
async function handleTestArcade(req, res, url, parseBody) {
  const route = url.pathname.replace(/^\/api\/test-arcade/, "") || "/";
  try {
    if (!ledger.enabled) {
      reply(res, 404, { error: "Test arcade is not enabled on this server.", code: "disabled" });
      return true;
    }
    if (route === "/status" && req.method === "GET") {
      reply(res, 200, ledger.status());
      return true;
    }
    const existing = readCookie(req);
    const account = ledger.sessionAccount(existing);
    const headers = account.id === existing ? {} : { "Set-Cookie": cookieHeader(req, account.id) };

    if (route === "/session" && req.method === "GET") {
      reply(res, 200, { account: ledger.view(account), status: ledger.status() }, headers);
      return true;
    }
    if (route === "/session/reset" && req.method === "POST") {
      // A fresh account always opens at zero. Nothing carries over.
      const fresh = ledger.sessionAccount("");
      reply(res, 200, { account: ledger.view(fresh) }, { "Set-Cookie": cookieHeader(req, fresh.id) });
      return true;
    }
    if (route === "/seed-account" && req.method === "POST") {
      const seed = ledger.seedAccount();
      reply(res, 200, { account: ledger.view(seed) }, { "Set-Cookie": cookieHeader(req, seed.id) });
      return true;
    }
    if (route === "/ledger" && req.method === "GET") {
      reply(res, 200, { entries: ledger.ledger(account, Number(url.searchParams.get("limit")) || 50).map(({ accountId, ...rest }) => rest) }, headers);
      return true;
    }
    if (route === "/exchange" && req.method === "POST") {
      const body = await parseBody(req);
      reply(res, 200, ledger.exchange(account, { requestId: body.requestId, direction: body.direction, amount: Number(body.amount) }), headers);
      return true;
    }
    if (route === "/limits" && req.method === "POST") {
      const body = await parseBody(req);
      reply(res, 200, { account: ledger.setLimit(account, body.dailyBuyLimitCharm === "" || body.dailyBuyLimitCharm === null || body.dailyBuyLimitCharm === undefined ? null : Number(body.dailyBuyLimitCharm)) }, headers);
      return true;
    }
    if (route === "/maw/session" && req.method === "GET") {
      reply(res, 200, ledger.mawSession(account), headers);
      return true;
    }
    if (route === "/maw/spin" && req.method === "POST") {
      reply(res, 200, ledger.mawSpin(account, await parseBody(req)), headers);
      return true;
    }
    reply(res, 404, { error: "Not found" });
    return true;
  } catch (error) {
    if (error instanceof ArcadeError) {
      reply(res, error.status, { error: error.message, code: error.code, state: error.state, rules: error.rules });
      return true;
    }
    throw error;
  }
}

// Public, production-safe arcade routes: honest status and the practice-only Maw spin.
const hits = new Map();
function limited(req) {
  const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
  const now = Date.now();
  const bucket = (hits.get(ip) || []).filter((t) => now - t < 60000);
  bucket.push(now);
  hits.set(ip, bucket);
  if (hits.size > 5000) hits.clear();
  return bucket.length > 120;
}

async function handleArcadePublic(req, res, url, parseBody) {
  const route = url.pathname.replace(/^\/api\/arcade/, "") || "/";
  if (route === "/status" && req.method === "GET") {
    reply(res, 200, {
      testWallet: ledger.enabled,
      practice: true,
      wallet: { available: ledger.enabled, exchange: ledger.enabled ? "test-only" : "disabled", reason: ledger.enabled ? "test preview only" : "pending owner approval, legal review and a secure CHARM integration" },
      realValue: false
    });
    return true;
  }
  if (route === "/maw/practice/spin" && req.method === "POST") {
    if (limited(req)) {
      reply(res, 429, { error: "Too many practice spins. Wait a moment." });
      return true;
    }
    try {
      reply(res, 200, { ...practiceSpin(await parseBody(req)), day: null });
    } catch (error) {
      if (error instanceof PracticeError) reply(res, error.status, { error: error.message });
      else throw error;
    }
    return true;
  }
  reply(res, 404, { error: "Not found" });
  return true;
}

module.exports = { handleTestArcade, handleArcadePublic, ledger };
