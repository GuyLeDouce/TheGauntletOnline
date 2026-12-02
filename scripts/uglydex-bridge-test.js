"use strict";

// UglyDex bridge tests: interoperability with the UglyDex reference signer/verifier
// (verbatim fixture), the full rejection matrix, replay and concurrency, fail-closed
// configuration, and an end-to-end run of the real server in production mode.

const assert = require("assert");
const http = require("http");
const crypto = require("crypto");
const path = require("path");
const { spawn } = require("child_process");
const { createBridge, signToken, verifyToken, createReplayCache, OPERATIONS } = require("../server/arcade/uglydex-bridge");

const SECRET = "t".repeat(16) + "s".repeat(16) + "-fixture-secret-not-real";
const KID = "kid-2026-a";
const NOW = 1_800_000_000_000; // fixed clock, ms
const SUB = "3f2a9c1e-5b7d-4e6f-8a1b-2c3d4e5f6a7b";
const DSC = "123456789012345678";
const ENV = { UGLYDEX_BRIDGE_SECRET: SECRET, UGLYDEX_BRIDGE_KEY_ID: KID };
const SPIN_BODY = JSON.stringify({ bet: 25, practice: true });

let ref;
const results = [];
let failures = 0;
function check(name, fn) {
  return Promise.resolve().then(fn).then(
    () => { results.push(["ok", name]); },
    (error) => { failures += 1; results.push(["FAIL", name, error && error.message]); }
  );
}

function claimsFor(op, body, over = {}) {
  const def = OPERATIONS[op];
  const iat = Math.floor(NOW / 1000);
  return {
    v: 1, iss: "uglydex", aud: "ugly-arcade", kid: KID, sub: SUB, dsc: DSC, adm: true,
    iat, exp: iat + 30, jti: crypto.randomBytes(16).toString("hex"),
    op, m: def.method, p: def.path, bh: ref.bodyHash(body || ""), ...over
  };
}

// Token signed by the UglyDex reference function.
function refToken(op, body, over, secret = SECRET) {
  return ref.signArcadeToken(claimsFor(op, body, over), secret);
}

function startServer(deps) {
  const bridge = createBridge({ env: ENV, now: () => NOW, summary: async () => ({ runs: 4, bestScore: 910, rank: 3 }), ...deps });
  const server = http.createServer((req, res) => {
    if (req.url.startsWith("/internal/uglydex")) bridge.handle(req, res);
    else { res.writeHead(404); res.end(); }
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, bridge, port: server.address().port })));
}

function request(port, { method = "GET", url, headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: url, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(text); } catch { /* not json */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

// Send the way the UglyDex client does (callArcade): exact body bytes, JSON content type.
function call(port, op, { body, token, over, rawUrl, method } = {}) {
  const def = OPERATIONS[op];
  const payload = def.method === "GET" ? "" : (body === undefined ? SPIN_BODY : body);
  const headers = { Accept: "application/json" };
  const tok = token === undefined ? refToken(op, payload, over) : token;
  if (tok !== null) headers.Authorization = `UglyDex-Bridge ${tok}`;
  if (payload) headers["Content-Type"] = "application/json";
  return request(port, { method: method || def.method, url: rawUrl || def.path, headers, body: payload || undefined });
}

async function main() {
  ref = await import(path.join(__dirname, "fixtures", "uglydex-arcade-contract.mts"));
  const { server, port } = await startServer();

  // ---- interoperability with the UglyDex reference code
  await check("reference-signed token accepted: status", async () => {
    const r = await call(port, "status");
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.json, { contract: 1, service: "ugly-arcade", practice: true, exchange: "disabled", testWallet: false });
  });
  await check("reference-signed token accepted: wallet", async () => {
    const r = await call(port, "walletStatus");
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.json, { available: false });
  });
  await check("reference-signed token accepted: summary (integers)", async () => {
    const r = await call(port, "insquigniationSummary");
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.json, { runs: 4, bestScore: 910, rank: 3 });
  });
  await check("reference-signed token accepted: practice spin packet", async () => {
    const r = await call(port, "mawPracticeSpin");
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.practice, true);
    assert.strictEqual(r.json.bet, 25);
    assert.strictEqual(r.json.state.balance, 0);
    assert(r.json.result && Array.isArray(r.json.result.initialGrid));
  });
  await check("UglyDex parsePracticeSpin output is accepted", async () => {
    const body = JSON.stringify(ref.parsePracticeSpin({ bet: 50, portalOnly: false, state: { revision: 2, charges: { 50: 1 } } }));
    const r = await call(port, "mawPracticeSpin", { body });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.bet, 50);
    assert.strictEqual(r.json.state.revision, 3);
  });
  await check("bridge signer output verifies with the reference verifier", async () => {
    // The reference verifier's own allowlist only knows the original four ops; the
    // practice ops are an extension UglyDex must add to arcadeOperations on its side.
    for (const op of Object.keys(ref.arcadeOperations)) {
      const body = op === "mawPracticeSpin" ? SPIN_BODY : "";
      const token = signToken(claimsFor(op, body), SECRET);
      const def = OPERATIONS[op];
      const ok = ref.verifyArcadeToken(token, SECRET, { aud: "ugly-arcade", kid: KID, method: def.method, path: def.path, body, now: NOW });
      assert(ok && ok.op === op, op);
    }
  });
  await check("non-ASCII body bytes hash exactly like the reference", async () => {
    const body = JSON.stringify({ bet: 25, practice: true, state: { note: "caf\u00e9 \u{1F40D}" } });
    const r = await call(port, "mawPracticeSpin", { body });
    assert.strictEqual(r.status, 200);
  });
  await check("responses carry no CORS headers and are no-store", async () => {
    const r = await call(port, "status");
    assert.strictEqual(r.headers["cache-control"], "no-store");
    assert(!Object.keys(r.headers).some((h) => h.startsWith("access-control-")));
    assert.strictEqual(r.headers["x-content-type-options"], "nosniff");
  });
  await check("a preflight OPTIONS is not answered with CORS", async () => {
    const r = await request(port, { method: "OPTIONS", url: OPERATIONS.status.path, headers: { Origin: "https://uglydex.com", "Access-Control-Request-Method": "GET" } });
    assert.strictEqual(r.status, 401);
    assert(!r.headers["access-control-allow-origin"]);
  });

  // ---- rejection matrix: always a generic 401
  const GENERIC = { error: "unauthorized" };
  async function rejects(name, make, status = 401) {
    await check("rejects: " + name, async () => {
      const r = await make();
      assert.strictEqual(r.status, status, `status ${r.status} ${r.text}`);
      if (status === 401) assert.deepStrictEqual(r.json, GENERIC);
    });
  }
  await rejects("no Authorization header", () => call(port, "status", { token: null }));
  await rejects("wrong scheme", () => request(port, { url: OPERATIONS.status.path, headers: { Authorization: `Bearer ${refToken("status", "")}` } }));
  await rejects("scheme only", () => request(port, { url: OPERATIONS.status.path, headers: { Authorization: "UglyDex-Bridge " } }));
  await rejects("lowercase scheme", () => request(port, { url: OPERATIONS.status.path, headers: { Authorization: `uglydex-bridge ${refToken("status", "")}` } }));
  await rejects("garbage token", () => call(port, "status", { token: "not.a.token" }));
  await rejects("two parts", () => call(port, "status", { token: "v1.abc" }));
  await rejects("wrong version prefix", () => call(port, "status", { token: refToken("status", "").replace(/^v1\./, "v2.") }));
  await rejects("signature from another secret", () => call(port, "status", { token: refToken("status", "", {}, "x".repeat(40)) }));
  await rejects("tampered payload keeps old signature", () => {
    const [v, p, s] = refToken("status", "").split(".");
    const claims = JSON.parse(Buffer.from(p, "base64url").toString());
    claims.dsc = "999999999999999999";
    return call(port, "status", { token: [v, Buffer.from(JSON.stringify(claims)).toString("base64url"), s].join(".") });
  });
  await rejects("truncated signature", () => call(port, "status", { token: refToken("status", "").slice(0, -4) }));
  await rejects("signature with trailing noise", () => call(port, "status", { token: refToken("status", "") + "=" }));
  await rejects("wrong kid", () => call(port, "status", { over: { kid: "other" } }));
  await rejects("wrong audience", () => call(port, "status", { over: { aud: "someone-else" } }));
  await rejects("wrong issuer", () => call(port, "status", { over: { iss: "evil" } }));
  await rejects("wrong version claim", () => call(port, "status", { over: { v: 2 } }));
  await rejects("adm false", () => call(port, "status", { over: { adm: false } }));
  await rejects("adm as string", () => call(port, "status", { over: { adm: "true" } }));
  await rejects("expired", () => call(port, "status", { over: { iat: 1_799_999_900, exp: 1_799_999_990 } }));
  await rejects("exp equals now", () => call(port, "status", { over: { exp: 1_800_000_000 } }));
  await rejects("iat 6 seconds in the future", () => call(port, "status", { over: { iat: 1_800_000_006, exp: 1_800_000_030 } }));
  await rejects("ttl over 60 seconds", () => call(port, "status", { over: { exp: 1_800_000_061 } }));
  await rejects("exp not after iat", () => call(port, "status", { over: { exp: 1_799_999_999 } }));
  await rejects("float iat", () => call(port, "status", { over: { iat: 1_800_000_000.5 } }));
  await rejects("string iat", () => call(port, "status", { over: { iat: "1800000000" } }));
  await rejects("bad jti (uppercase)", () => call(port, "status", { over: { jti: "A".repeat(32) } }));
  await rejects("bad jti (short)", () => call(port, "status", { over: { jti: "ab" } }));
  await rejects("bad dsc (16 digits)", () => call(port, "status", { over: { dsc: "1234567890123456" } }));
  await rejects("bad dsc (letters)", () => call(port, "status", { over: { dsc: "12345678901234567x" } }));
  await rejects("bad sub", () => call(port, "status", { over: { sub: "collector-1" } }));
  await rejects("unknown op", () => call(port, "status", { over: { op: "grantCredits" } }));
  await rejects("op name matches a different path", () => call(port, "status", { over: { op: "walletStatus" } }));
  await rejects("method claim wrong", () => call(port, "status", { over: { m: "POST" } }));
  await rejects("extra claim", () => call(port, "status", { over: { extra: 1 } }));
  await rejects("token for status used on wallet path", () => call(port, "walletStatus", { token: refToken("status", "") }));
  await rejects("token for wallet used on summary path", () => call(port, "insquigniationSummary", { token: refToken("walletStatus", "") }));
  await rejects("token for GET used with POST to the spin path", () => call(port, "mawPracticeSpin", { token: refToken("status", SPIN_BODY) }));
  await rejects("wrong HTTP method with a valid token", () => call(port, "status", { method: "POST" }));
  await rejects("PUT on spin path", () => call(port, "mawPracticeSpin", { method: "PUT" }));
  await rejects("query string appended", () => call(port, "status", { rawUrl: OPERATIONS.status.path + "?x=1" }));
  await rejects("trailing slash", () => call(port, "status", { rawUrl: OPERATIONS.status.path + "/" }));
  await rejects("dot segment path", () => call(port, "status", { rawUrl: "/internal/uglydex/v1/./status" }));
  await rejects("encoded path", () => call(port, "status", { rawUrl: "/internal/uglydex/v1/%73tatus" }));
  await rejects("double slash path", () => call(port, "status", { rawUrl: "/internal/uglydex//v1/status" }));
  await rejects("unknown path under the prefix", () => call(port, "status", { rawUrl: "/internal/uglydex/v1/exchange" }));
  await rejects("token in query string only", () => request(port, { url: OPERATIONS.status.path + "?token=" + encodeURIComponent(refToken("status", "")) }));
  await rejects("token in a different header", () => request(port, { url: OPERATIONS.status.path, headers: { "X-Authorization": `UglyDex-Bridge ${refToken("status", "")}` } }));
  await rejects("body changed after signing", () => call(port, "mawPracticeSpin", { token: refToken("mawPracticeSpin", SPIN_BODY), body: JSON.stringify({ bet: 1000, practice: true }) }));
  await rejects("whitespace-changed body", () => call(port, "mawPracticeSpin", { token: refToken("mawPracticeSpin", SPIN_BODY), body: SPIN_BODY.replace("{", "{ ") }));
  await rejects("GET carrying a body", () => request(port, { url: OPERATIONS.status.path, headers: { Authorization: `UglyDex-Bridge ${refToken("status", "")}`, "Content-Length": "2" }, body: "{}" }));
  await rejects("POST with empty body but body hash of a spin", () => request(port, { method: "POST", url: OPERATIONS.mawPracticeSpin.path, headers: { Authorization: `UglyDex-Bridge ${refToken("mawPracticeSpin", SPIN_BODY)}` } }));
  await rejects("oversize body (413)", () => call(port, "mawPracticeSpin", { body: JSON.stringify({ bet: 25, practice: true, state: { pad: "x".repeat(5000) } }) }), 413);

  // Valid signature but invalid inputs reach the handler and get a 4xx, never a spin.
  async function badInput(name, body, status = 400) {
    await check("input: " + name, async () => {
      const r = await call(port, "mawPracticeSpin", { body });
      assert.strictEqual(r.status, status, r.text);
    });
  }
  await badInput("null JSON", "null");
  await badInput("array JSON", "[]");
  await badInput("malformed JSON", "{bad");
  await badInput("empty body", "");
  await badInput("practice flag missing", JSON.stringify({ bet: 25 }));
  await badInput("practice flag false", JSON.stringify({ bet: 25, practice: false }));
  await badInput("practice flag as string", JSON.stringify({ bet: 25, practice: "true" }));
  await badInput("buyFrenzy key", JSON.stringify({ bet: 25, practice: true, buyFrenzy: true }));
  await badInput("unknown key", JSON.stringify({ bet: 25, practice: true, balance: 100000 }));
  await badInput("portalOnly not boolean", JSON.stringify({ bet: 25, practice: true, portalOnly: 1 }));
  await badInput("state not object", JSON.stringify({ bet: 25, practice: true, state: 5 }));
  await badInput("state null", JSON.stringify({ bet: 25, practice: true, state: null }));
  await badInput("bet not on the ladder", JSON.stringify({ bet: 7, practice: true }));
  await badInput("portalOnly with no bonus (409)", JSON.stringify({ bet: 25, practice: true, portalOnly: true }), 409);

  // ---- replay
  await check("replay of the same token is rejected", async () => {
    const token = refToken("status", "");
    const a = await call(port, "status", { token });
    const b = await call(port, "status", { token });
    assert.strictEqual(a.status, 200);
    assert.strictEqual(b.status, 401);
  });
  await check("a rejected request does not consume the nonce (body verified first)", async () => {
    const jti = crypto.randomBytes(16).toString("hex");
    const token = refToken("mawPracticeSpin", SPIN_BODY, { jti });
    const tampered = await call(port, "mawPracticeSpin", { token, body: JSON.stringify({ bet: 50, practice: true }) });
    assert.strictEqual(tampered.status, 401);
    const good = await call(port, "mawPracticeSpin", { token });
    assert.strictEqual(good.status, 200);
  });
  await check("20 concurrent uses of one token: exactly one succeeds", async () => {
    const token = refToken("status", "");
    const all = await Promise.all(Array.from({ length: 20 }, () => call(port, "status", { token })));
    assert.strictEqual(all.filter((r) => r.status === 200).length, 1);
    assert.strictEqual(all.filter((r) => r.status === 401).length, 19);
  });
  await check("60 concurrent distinct requests all succeed", async () => {
    const ops = ["status", "walletStatus", "insquigniationSummary", "mawPracticeSpin"];
    const all = await Promise.all(Array.from({ length: 60 }, (_, i) => call(port, ops[i % 4])));
    assert.strictEqual(all.filter((r) => r.status === 200).length, 60);
  });
  await check("nonce is released for reuse only after exp (cache semantics)", async () => {
    const cache = createReplayCache(3);
    assert.strictEqual(cache.consume("a", 100, 90), true);
    assert.strictEqual(cache.consume("a", 100, 99), false);
    assert.strictEqual(cache.consume("a", 100, 100), true);
  });
  await check("full replay cache fails closed with 503, then recovers after expiry", async () => {
    let clock = NOW;
    const small = await startServer({ capacity: 3, now: () => clock });
    const mk = () => call(small.port, "status");
    assert.strictEqual((await mk()).status, 200);
    assert.strictEqual((await mk()).status, 200);
    assert.strictEqual((await mk()).status, 200);
    const full = await mk();
    assert.strictEqual(full.status, 503);
    assert.deepStrictEqual(full.json, { error: "unavailable" });
    assert.strictEqual(small.bridge.replay.size(), 3);
    clock += 31_000;
    const iat = Math.floor(clock / 1000);
    const again = await call(small.port, "status", { over: { iat, exp: iat + 30 } });
    assert.strictEqual(again.status, 200);
    small.server.close();
  });
  await check("cache stays bounded under a flood", async () => {
    const small = await startServer({ capacity: 50 });
    await Promise.all(Array.from({ length: 200 }, () => call(small.port, "status")));
    assert(small.bridge.replay.size() <= 50);
    small.server.close();
  });

  // ---- handler behaviour
  await check("summary identity comes from the verified token, never the query", async () => {
    let seen = null;
    const s = await startServer({ summary: async (id) => { seen = id; return { runs: 1, bestScore: 2, rank: 3 }; } });
    const spoof = await call(s.port, "insquigniationSummary", { rawUrl: OPERATIONS.insquigniationSummary.path + "?dsc=999999999999999999" });
    assert.strictEqual(spoof.status, 401);
    assert.strictEqual(seen, null);
    const ok = await call(s.port, "insquigniationSummary");
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(seen, DSC);
    assert(!JSON.stringify(ok.json).includes(DSC));
    s.server.close();
  });
  await check("summary: unknown or invalid values become null, never fabricated", async () => {
    for (const value of [null, undefined, {}, { runs: -1, bestScore: 1.5, rank: "3" }, { runs: null, bestScore: null, rank: null }]) {
      const s = await startServer({ summary: async () => value });
      const r = await call(s.port, "insquigniationSummary");
      assert.strictEqual(r.status, 200);
      assert.deepStrictEqual(r.json, { runs: null, bestScore: null, rank: null });
      s.server.close();
    }
  });
  await check("summary: a database failure is a generic 503 with no detail", async () => {
    const quiet = console.error;
    console.error = () => {};
    try {
      const s = await startServer({ summary: async () => { throw Object.assign(new Error("password=hunter2 host=db"), { code: "XX000" }); } });
      const r = await call(s.port, "insquigniationSummary");
      assert.strictEqual(r.status, 503);
      assert.deepStrictEqual(r.json, { error: "unavailable" });
      assert(!r.text.includes("hunter2"));
      s.server.close();
    } finally { console.error = quiet; }
  });
  await check("practice spin never touches value: zero balance, no cookie", async () => {
    const r = await call(port, "mawPracticeSpin");
    assert.strictEqual(r.json.state.balance, 0);
    assert(!r.headers["set-cookie"]);
  });
  await check("the bridge exposes no write, exchange, grant or balance operation", async () => {
    assert.deepStrictEqual(Object.keys(OPERATIONS).sort(), ["insquigniationPracticeActive", "insquigniationPracticeAdvance", "insquigniationPracticeChoice", "insquigniationPracticeStart", "insquigniationSummary", "mawPracticeSpin", "status", "walletStatus"]);
  });

  // ---- configuration fails closed (404 on every internal path)
  async function configCase(name, env) {
    await check("config: " + name + " answers 404", async () => {
      const s = await startServer({ env });
      for (const op of Object.keys(OPERATIONS)) {
        const r = await call(s.port, op);
        assert.strictEqual(r.status, 404, op);
        assert(!r.json.contract);
      }
      const bare = await request(s.port, { url: "/internal/uglydex/v1/anything" });
      assert.strictEqual(bare.status, 404);
      s.server.close();
    });
  }
  await configCase("secret unset", { UGLYDEX_BRIDGE_KEY_ID: KID });
  await configCase("secret too short (31 chars)", { UGLYDEX_BRIDGE_SECRET: "a".repeat(31), UGLYDEX_BRIDGE_KEY_ID: KID });
  await configCase("key id unset", { UGLYDEX_BRIDGE_SECRET: SECRET });
  await configCase("key id invalid", { UGLYDEX_BRIDGE_SECRET: SECRET, UGLYDEX_BRIDGE_KEY_ID: "bad kid!" });
  await configCase("audience invalid", { ...ENV, UGLYDEX_BRIDGE_AUDIENCE: "has space" });
  await configCase("empty env", {});
  await check("config: 32-character secret is accepted", async () => {
    const secret = "k".repeat(32);
    const s = await startServer({ env: { UGLYDEX_BRIDGE_SECRET: secret, UGLYDEX_BRIDGE_KEY_ID: KID } });
    const r = await call(s.port, "status", { token: refToken("status", "", {}, secret) });
    assert.strictEqual(r.status, 200);
    s.server.close();
  });
  await check("config: custom audience is enforced, default is rejected", async () => {
    const s = await startServer({ env: { ...ENV, UGLYDEX_BRIDGE_AUDIENCE: "arcade-staging" } });
    assert.strictEqual((await call(s.port, "status", { over: { aud: "arcade-staging" } })).status, 200);
    assert.strictEqual((await call(s.port, "status")).status, 401);
    s.server.close();
  });
  await check("verifyToken is pure and rejects non-string headers", async () => {
    const cfg = { secret: SECRET, kid: KID, audience: "ugly-arcade" };
    const rq = { method: "GET", path: "/", body: Buffer.alloc(0) };
    assert.strictEqual(verifyToken(undefined, cfg, rq, 1), null);
    assert.strictEqual(verifyToken(["a"], cfg, rq, 1), null);
  });

  server.close();

  // ---- the real server.js, production mode, bridge enabled, no database
  await e2e();

  for (const [state, name, message] of results) console.log(`${state === "ok" ? "ok  " : "FAIL"} ${name}${message ? " :: " + message : ""}`);
  console.log(`\n${results.length - failures} passed, ${failures} failed`);
  if (failures) process.exit(1);
}

function startRealServer(env) {
  return new Promise((resolve, reject) => {
    const port = 20000 + Math.floor(Math.random() * 20000);
    const clean = { ...process.env };
    for (const key of Object.keys(clean)) if (/^(DATABASE_URL|UGLYDEX_|ARCADE_|DISCORD_|ALCHEMY|ADMIN_)/.test(key)) delete clean[key];
    const child = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...clean, PORT: String(port), ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (d) => { output += d; });
    child.stderr.on("data", (d) => { output += d; });
    const started = Date.now();
    (function wait() {
      request(port, { url: "/health" }).then(() => resolve({ child, port }), () => {
        if (Date.now() - started > 8000) { child.kill(); reject(new Error("server did not start: " + output.slice(-400))); } else setTimeout(wait, 150);
      });
    })();
  });
}

// Real-clock token signed by the reference code.
function liveToken(op, body, secret = SECRET) {
  const def = OPERATIONS[op];
  const iat = Math.floor(Date.now() / 1000);
  return ref.signArcadeToken({ v: 1, iss: "uglydex", aud: "ugly-arcade", kid: KID, sub: SUB, dsc: DSC, adm: true, iat, exp: iat + 30, jti: crypto.randomBytes(16).toString("hex"), op, m: def.method, p: def.path, bh: ref.bodyHash(body) }, secret);
}

async function e2e() {
  const live = await startRealServer({ NODE_ENV: "production", ARCADE_TEST_EXCHANGE: "1", ARCADE_TEST_SEED: "1", ...ENV });
  const off = await startRealServer({ NODE_ENV: "production" });
  try {
    await check("e2e production: reference-signed status through the real server", async () => {
      const r = await request(live.port, { url: OPERATIONS.status.path, headers: { Authorization: `UglyDex-Bridge ${liveToken("status", "")}` } });
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.json.exchange, "disabled");
      assert.strictEqual(r.json.testWallet, false);
    });
    await check("e2e production: practice spin through the real server", async () => {
      const r = await request(live.port, { method: "POST", url: OPERATIONS.mawPracticeSpin.path, headers: { "Content-Type": "application/json", Authorization: `UglyDex-Bridge ${liveToken("mawPracticeSpin", SPIN_BODY)}` }, body: SPIN_BODY });
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.json.practice, true);
    });
    await check("e2e production: summary with no database returns nulls", async () => {
      const r = await request(live.port, { url: OPERATIONS.insquigniationSummary.path, headers: { Authorization: `UglyDex-Bridge ${liveToken("insquigniationSummary", "")}` } });
      assert.strictEqual(r.status, 200);
      assert.deepStrictEqual(r.json, { runs: null, bestScore: null, rank: null });
    });
    await check("e2e production: guest and spoofed identity headers get 401", async () => {
      const guest = await request(live.port, { url: OPERATIONS.status.path });
      const spoof = await request(live.port, { url: OPERATIONS.status.path, headers: { "X-Admin": "1", "X-Discord-Id": DSC, Cookie: "ugly_test_acct=x", Origin: "https://uglydex.com" } });
      assert.strictEqual(guest.status, 401);
      assert.strictEqual(spoof.status, 401);
    });
    await check("e2e production: unknown internal path with a valid token is 401", async () => {
      const r = await request(live.port, { url: "/internal/uglydex/v1/exchange", headers: { Authorization: `UglyDex-Bridge ${liveToken("status", "")}` } });
      assert.strictEqual(r.status, 401);
    });
    await check("e2e production: test ledger stays closed even with test flags set", async () => {
      for (const p of ["status", "session", "seed-account", "exchange", "ledger"]) {
        assert.strictEqual((await request(live.port, { url: "/api/test-arcade/" + p })).status, 404, p);
      }
      const arcade = await request(live.port, { url: "/api/arcade/status" });
      assert.strictEqual(arcade.json.testWallet, false);
      assert.strictEqual(arcade.json.realValue, false);
    });
    await check("e2e regression: lobby, games, wallet, health, config, OAuth redirect unchanged", async () => {
      for (const p of ["/", "/games/insquigniation/", "/games/enter-the-maw/", "/wallet/", "/health", "/api/config"]) {
        assert.strictEqual((await request(live.port, { url: p })).status, 200, p);
      }
      const oauth = await request(live.port, { url: "/?discord=connected" });
      assert.strictEqual(oauth.status, 302);
      assert.strictEqual(oauth.headers.location, "/games/insquigniation/?discord=connected");
      const spin = await request(live.port, { method: "POST", url: "/api/arcade/maw/practice/spin", headers: { "Content-Type": "application/json" }, body: SPIN_BODY });
      assert.strictEqual(spin.status, 200);
    });
    await check("e2e unconfigured: every internal path is 404 and public pages still work", async () => {
      for (const op of Object.keys(OPERATIONS)) {
        const def = OPERATIONS[op];
        const r = await request(off.port, { method: def.method, url: def.path, headers: { Authorization: `UglyDex-Bridge ${liveToken(op, "")}` } });
        assert.strictEqual(r.status, 404, op);
      }
      assert.strictEqual((await request(off.port, { url: "/games/insquigniation/" })).status, 200);
    });
  } finally {
    live.child.kill();
    off.child.kill();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
