"use strict";

// UglyDex -> Arcade admin-only service bridge, contract v1.
// Fixed origin, four allowlisted operations, signed short-lived request tokens.
// Read-only apart from the stateless practice spin; no CHARM, wallet, exchange or
// balance operation exists here. See docs/UGLYDEX-BRIDGE.md.

const crypto = require("crypto");
const { practiceSpin, PracticeError } = require("./practice");
const { createPracticeStore } = require("./insquigniation-practice");

const PREFIX = "/internal/uglydex";
const CONTRACT_VERSION = 1;
const ISSUER = "uglydex";
const DEFAULT_AUDIENCE = "ugly-arcade";
const MAX_TTL_SECONDS = 60;
const MAX_SKEW_SECONDS = 5;
const MAX_BODY_BYTES = 4096;
const MAX_TOKEN_CHARS = 2048;
const MAX_RESPONSE_BYTES = 256 * 1024;
const REPLAY_CAPACITY = 10000;

const OPERATIONS = {
  status: { method: "GET", path: "/internal/uglydex/v1/status" },
  insquigniationSummary: { method: "GET", path: "/internal/uglydex/v1/insquigniation/summary" },
  mawPracticeSpin: { method: "POST", path: "/internal/uglydex/v1/maw/practice/spin" },
  walletStatus: { method: "GET", path: "/internal/uglydex/v1/wallet" },
  // v1 extension: native InSquigniation practice (no value, isolated in-memory runs)
  insquigniationPracticeActive: { method: "GET", path: "/internal/uglydex/v1/insquigniation/practice/active" },
  insquigniationPracticeStart: { method: "POST", path: "/internal/uglydex/v1/insquigniation/practice/start" },
  insquigniationPracticeChoice: { method: "POST", path: "/internal/uglydex/v1/insquigniation/practice/choice" },
  insquigniationPracticeAdvance: { method: "POST", path: "/internal/uglydex/v1/insquigniation/practice/advance" }
};

const CLAIM_KEYS = ["v", "iss", "aud", "kid", "sub", "dsc", "adm", "iat", "exp", "jti", "op", "m", "p", "bh"];
const TOKEN_RE = /^v1\.([A-Za-z0-9_-]{1,1500})\.([A-Za-z0-9_-]{43})$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const AUD_RE = /^[A-Za-z0-9._:-]{1,64}$/;

class BridgeError extends Error {
  constructor(status) {
    super("bridge error");
    this.status = status;
  }
}

function b64url(buffer) {
  return Buffer.from(buffer).toString("base64url");
}

function sha256Hex(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

// Returns null when the bridge is not (validly) configured: every path then 404s.
function readConfig(env) {
  const secret = env.UGLYDEX_BRIDGE_SECRET;
  const kid = env.UGLYDEX_BRIDGE_KEY_ID;
  const audience = env.UGLYDEX_BRIDGE_AUDIENCE || DEFAULT_AUDIENCE;
  if (typeof secret !== "string" || secret.length < 32) return null;
  if (typeof kid !== "string" || !KID_RE.test(kid)) return null;
  if (typeof audience !== "string" || !AUD_RE.test(audience)) return null;
  return { secret, kid, audience };
}

function createReplayCache(capacity = REPLAY_CAPACITY) {
  const seen = new Map(); // jti -> exp (unix seconds)
  function purge(now) {
    for (const [jti, exp] of seen) if (exp <= now) seen.delete(jti);
  }
  return {
    // true = accepted and recorded, false = replay, null = full (fail closed)
    consume(jti, exp, now) {
      if (seen.has(jti) && seen.get(jti) > now) return false;
      if (seen.size >= capacity) purge(now);
      if (seen.size >= capacity) return null;
      seen.set(jti, exp);
      return true;
    },
    size: () => seen.size
  };
}

function signToken(claims, secret) {
  const payload = b64url(JSON.stringify(claims));
  const sig = crypto.createHmac("sha256", secret).update("v1." + payload).digest("base64url");
  return `v1.${payload}.${sig}`;
}

// Pure verification. Returns the claims or null. Does not touch the replay cache.
function verifyToken(header, cfg, request, nowSeconds) {
  if (typeof header !== "string" || header.length > MAX_TOKEN_CHARS) return null;
  const scheme = "UglyDex-Bridge ";
  if (!header.startsWith(scheme)) return null;
  const match = TOKEN_RE.exec(header.slice(scheme.length));
  if (!match) return null;
  const [, payload, sig] = match;
  const want = crypto.createHmac("sha256", cfg.secret).update("v1." + payload).digest();
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || b64url(got) !== sig || !crypto.timingSafeEqual(got, want)) return null;
  let claims;
  try {
    const raw = Buffer.from(payload, "base64url");
    if (b64url(raw) !== payload) return null;
    claims = JSON.parse(raw.toString("utf8"));
  } catch {
    return null;
  }
  if (!claims || typeof claims !== "object" || Array.isArray(claims)) return null;
  const keys = Object.keys(claims);
  if (keys.length !== CLAIM_KEYS.length || !CLAIM_KEYS.every((key) => Object.prototype.hasOwnProperty.call(claims, key))) return null;
  const operation = typeof claims.op === "string" && Object.prototype.hasOwnProperty.call(OPERATIONS, claims.op) ? OPERATIONS[claims.op] : null;
  if (
    !operation ||
    claims.v !== CONTRACT_VERSION ||
    claims.iss !== ISSUER ||
    claims.aud !== cfg.audience ||
    claims.kid !== cfg.kid ||
    claims.adm !== true ||
    typeof claims.sub !== "string" || !UUID_RE.test(claims.sub) ||
    typeof claims.dsc !== "string" || !/^\d{17,20}$/.test(claims.dsc) ||
    typeof claims.jti !== "string" || !/^[0-9a-f]{32}$/.test(claims.jti) ||
    !Number.isSafeInteger(claims.iat) || !Number.isSafeInteger(claims.exp) ||
    claims.exp <= claims.iat ||
    claims.exp - claims.iat > MAX_TTL_SECONDS ||
    claims.iat > nowSeconds + MAX_SKEW_SECONDS ||
    claims.exp <= nowSeconds ||
    claims.m !== operation.method || claims.p !== operation.path ||
    claims.m !== request.method || claims.p !== request.path ||
    typeof claims.bh !== "string" || !/^[0-9a-f]{64}$/.test(claims.bh) ||
    claims.bh !== sha256Hex(request.body)
  ) return null;
  return claims;
}

function parseJsonObject(body) {
  try {
    const value = JSON.parse(body.toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function readBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on("data", (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        done = true;
        reject(new BridgeError(413));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => { if (!done) { done = true; resolve(Buffer.concat(chunks)); } });
    req.on("error", () => { if (!done) { done = true; reject(new BridgeError(400)); } });
  });
}

function reply(res, status, body) {
  const text = JSON.stringify(body);
  if (Buffer.byteLength(text) > MAX_RESPONSE_BYTES) {
    res.writeHead(502, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    res.end('{"error":"unavailable"}');
    return;
  }
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  res.end(text);
}

const NOT_FOUND = { error: "Not found" };
const UNAUTHORIZED = { error: "unauthorized" };

// deps: { env, now, summary(discordId), spin(body) } so tests can inject.
function createBridge(deps = {}) {
  const env = deps.env || process.env;
  const now = deps.now || (() => Date.now());
  const summary = deps.summary || (async (discordId) => require("../db").getInsquigniationSummaryByDiscord(discordId));
  const spin = deps.spin || practiceSpin;
  const practice = deps.practice || createPracticeStore({ now });
  const replay = createReplayCache(deps.capacity);

  const handlers = {
    status: async () => [200, { contract: CONTRACT_VERSION, service: "ugly-arcade", practice: true, exchange: "disabled", testWallet: false }],
    walletStatus: async () => [200, { available: false }],
    insquigniationSummary: async (claims) => {
      const value = await summary(claims.dsc);
      const int = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : null);
      return [200, { runs: int(value && value.runs), bestScore: int(value && value.bestScore), rank: int(value && value.rank) }];
    },
    insquigniationPracticeActive: async (claims) => practice.active(claims),
    insquigniationPracticeStart: async (claims, body) => { const input = parseJsonObject(body); return input ? practice.start(claims, input) : [400, { error: "Invalid request." }]; },
    insquigniationPracticeChoice: async (claims, body) => { const input = parseJsonObject(body); return input ? practice.choice(claims, input) : [400, { error: "Invalid request." }]; },
    insquigniationPracticeAdvance: async (claims, body) => { const input = parseJsonObject(body); return input ? practice.advance(claims, input) : [400, { error: "Invalid request." }]; },
    mawPracticeSpin: async (claims, body) => {
      let input;
      try {
        input = JSON.parse(body.toString("utf8"));
      } catch {
        return [400, { error: "Invalid request." }];
      }
      if (!input || typeof input !== "object" || Array.isArray(input)) return [400, { error: "Invalid request." }];
      const allowed = new Set(["bet", "portalOnly", "state", "practice"]);
      if (input.practice !== true || Object.keys(input).some((key) => !allowed.has(key))) return [400, { error: "Invalid request." }];
      if (input.portalOnly !== undefined && typeof input.portalOnly !== "boolean") return [400, { error: "Invalid request." }];
      if (input.state !== undefined && (!input.state || typeof input.state !== "object" || Array.isArray(input.state))) return [400, { error: "Invalid request." }];
      try {
        return [200, { ...spin(input), day: null }];
      } catch (error) {
        if (error instanceof PracticeError) return [error.status, { error: error.message }];
        throw error;
      }
    }
  };

  // Returns true when the request belongs to the bridge (always, under the prefix).
  async function handle(req, res) {
    const rawUrl = String(req.url || "");
    const cfg = readConfig(env);
    if (!cfg) {
      reply(res, 404, NOT_FOUND);
      return true;
    }
    try {
      // The raw request target must be exactly an allowlisted path: no query,
      // no dot segments, no encoding tricks.
      const request = { method: req.method, path: rawUrl, body: Buffer.alloc(0) };
      if (rawUrl.length > 200) throw new BridgeError(401);
      if (req.method === "POST" || req.method === "GET") request.body = await readBody(req);
      const claims = verifyToken(req.headers.authorization, cfg, request, Math.floor(now() / 1000));
      if (!claims) throw new BridgeError(401);
      // Verified. Only now consume the nonce.
      const consumed = replay.consume(claims.jti, claims.exp, Math.floor(now() / 1000));
      if (consumed === false) throw new BridgeError(401);
      if (consumed === null) throw new BridgeError(503);
      const [status, body] = await handlers[claims.op](claims, request.body);
      reply(res, status, body);
    } catch (error) {
      if (error instanceof BridgeError) {
        reply(res, error.status, error.status === 401 ? UNAUTHORIZED : error.status === 503 ? { error: "unavailable" } : { error: "Request rejected" });
      } else {
        console.error("uglydex bridge error:", error && error.code ? error.code : "internal");
        reply(res, 503, { error: "unavailable" });
      }
    }
    return true;
  }

  return { handle, replay, practice };
}

function isBridgePath(pathname) {
  return pathname === PREFIX || pathname.startsWith(PREFIX + "/");
}

module.exports = { createBridge, isBridgePath, readConfig, signToken, verifyToken, createReplayCache, OPERATIONS, MAX_BODY_BYTES, REPLAY_CAPACITY };
