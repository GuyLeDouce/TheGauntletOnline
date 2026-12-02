"use strict";
// Tests for the UGLY ARCADE test-only ledger and routes. No network beyond localhost, no database.
const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { createLedger, ArcadeError } = require("../server/arcade/test-ledger");

const ON = { ARCADE_TEST_EXCHANGE: "1" };
const rid = () => crypto.randomUUID();
const throwsCode = (fn, code) => { try { fn(); } catch (e) { assert(e instanceof ArcadeError, String(e)); assert.strictEqual(e.code, code); return; } assert.fail(`expected ${code}`); };

function unit() {
  // engine provenance
  const hash = crypto.createHash("sha256").update(fs.readFileSync(path.join(__dirname, "../server/arcade/maw/engine.js"))).digest("hex");
  assert.strictEqual(hash, "8eddb5d528a16a48387e7df5a3d9e2d405bd5214d2721be4f35658928597d3d6", "engine.js must stay byte-identical to the public client engine");
  assert.strictEqual(hash, crypto.createHash("sha256").update(fs.readFileSync(path.join(__dirname, "../public/games/enter-the-maw/engine.js"))).digest("hex"), "served engine copy differs");

  // structurally disabled
  assert.strictEqual(createLedger({}).enabled, false);
  assert.strictEqual(createLedger({ ...ON, DATABASE_URL: "postgres://x" }).enabled, false, "must refuse next to a database");
  assert.strictEqual(createLedger({ ...ON, ARCADE_PRODUCTION: "1" }).enabled, false, "must refuse in production");
  for (const k of ["DATABASE_URL_LEADERBOARD", "DISCORD_CLIENT_SECRET", "ALCHEMY_API_KEY", "ADMIN_SECRET"]) {
    assert.strictEqual(createLedger({ ...ON, [k]: "x" }).enabled, false, `must refuse when ${k} is set`);
  }
  assert.strictEqual(createLedger({ ...ON, NODE_ENV: "production" }).enabled, false, "must refuse in NODE_ENV=production");
  throwsCode(() => createLedger({}).sessionAccount(""), "disabled");

  // practice mode: no wallet, no debit, no buy, state clamped
  const { practiceSpin, PracticeError } = require("../server/arcade/practice");
  // runtimes without a global WebCrypto must still work (production regression)
  const savedCrypto = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true });
  try {
    practiceSpin({ bet: 25, state: {} });
    const NL = createLedger({ ...ON, ARCADE_TEST_SEED: "1" });
    const na = NL.seedAccount();
    NL.exchange(na, { requestId: rid(), direction: "buy-credits", amount: 100 });
    NL.mawSpin(na, { bet: 25, revision: 0, request: rid() });
  } finally { if (savedCrypto) Object.defineProperty(globalThis, "crypto", savedCrypto); }
  const pr = practiceSpin({ bet: 25, state: {} });
  assert.strictEqual(pr.state.balance, 0);
  assert.strictEqual(pr.practice, true);
  assert.throws(() => practiceSpin({ bet: 25, buyFrenzy: true }), PracticeError);
  assert.throws(() => practiceSpin({ bet: 7 }), PracticeError);
  assert.throws(() => practiceSpin({ bet: 25, portalOnly: true, state: { free: 0 } }), PracticeError);
  assert.throws(() => practiceSpin({ bet: 25, state: { free: 3, bet: 25 } }), PracticeError, "bonus needs portalOnly");
  for (let i = 0; i < 500; i++) { const r = practiceSpin({ bet: 100, state: { charges: { 100: 99 }, free: 1e9 } }).state; assert(r.free <= 60 && r.balance === 0); }

  // zero opening balance, no seed by default
  const L = createLedger(ON);
  const a = L.sessionAccount("");
  assert.deepStrictEqual(L.view(a).balances, { credits: 0, testCharm: 0 });
  assert.strictEqual(L.status().seedAvailable, false);
  throwsCode(() => L.seedAccount(), "seed_disabled");
  assert.strictEqual(L.ledger(a).length, 0);
  throwsCode(() => L.exchange(a, { requestId: rid(), direction: "buy-credits", amount: 5 }), "insufficient_balance");
  throwsCode(() => L.mawSpin(a, { bet: 25, revision: 0, request: rid() }), "insufficient_credits");
  // every new session starts at zero again, no carry over
  assert.deepStrictEqual(L.view(L.sessionAccount("")).balances, { credits: 0, testCharm: 0 });

  // owner-specified 1:1 rate, no env override, no fee
  const N = createLedger({ ARCADE_TEST_EXCHANGE: "1", ARCADE_TEST_SEED: "1", ARCADE_TEST_RATE_CREDITS_PER_CHARM: "10" });
  assert.strictEqual(N.status().conversion.creditsPerCharm, 1);
  assert.strictEqual(N.status().conversion.ownerSpecified, true);
  assert.strictEqual("provisional" in N.status().conversion, false);
  { const na = N.seedAccount(); const r = N.exchange(na, { requestId: rid(), direction: "buy-credits", amount: 7 });
    assert.strictEqual(r.account.balances.credits, 7); assert.strictEqual(r.account.balances.testCharm, N.view(na).balances.testCharm);
    const back = N.exchange(na, { requestId: rid(), direction: "sell-credits", amount: 7 });
    assert.strictEqual(back.account.balances.credits, 0); }

  // seeded account only with the flag; separate from normal accounts
  const S = createLedger({ ...ON, ARCADE_TEST_SEED: "1" });
  const seed = S.seedAccount();
  assert.strictEqual(seed.kind, "seeded-test");
  assert.strictEqual(S.view(seed).balances.credits, 0);
  assert(S.view(seed).balances.testCharm > 0);
  assert.deepStrictEqual(S.view(S.sessionAccount("")).balances, { credits: 0, testCharm: 0 });

  // exchange, replay, reuse conflict
  const id = rid();
  const first = S.exchange(seed, { requestId: id, direction: "buy-credits", amount: 100 });
  assert.strictEqual(first.account.balances.credits, 100);
  const again = S.exchange(seed, { requestId: id, direction: "buy-credits", amount: 100 });
  assert.strictEqual(again.replayed, true);
  assert.strictEqual(S.view(seed).balances.credits, 100, "replay must not double apply");
  throwsCode(() => S.exchange(seed, { requestId: id, direction: "buy-credits", amount: 7 }), "request_reuse");
  throwsCode(() => S.exchange(seed, { requestId: rid(), direction: "sell-credits", amount: 1.5 }), "bad_amount");
  throwsCode(() => S.exchange(seed, { requestId: rid(), direction: "buy-credits", amount: -1 }), "bad_amount");
  throwsCode(() => S.exchange(seed, { requestId: rid(), direction: "buy-credits", amount: 1e9 }), "insufficient_balance");
  S.exchange(seed, { requestId: rid(), direction: "sell-credits", amount: 100 });

  // user-set limit
  const LL = createLedger({ ...ON, ARCADE_TEST_SEED: "1" });
  const ls = LL.seedAccount();
  LL.setLimit(ls, 50);
  throwsCode(() => LL.exchange(ls, { requestId: rid(), direction: "buy-credits", amount: 51 }), "limit_reached");
  LL.exchange(ls, { requestId: rid(), direction: "buy-credits", amount: 50 });
  throwsCode(() => LL.exchange(ls, { requestId: rid(), direction: "buy-credits", amount: 1 }), "limit_reached");
  throwsCode(() => LL.setLimit(ls, null), "limit_locked");

  // conservation across many spins
  const M = createLedger({ ...ON, ARCADE_TEST_SEED: "1" });
  const p = M.seedAccount();
  M.exchange(p, { requestId: rid(), direction: "buy-credits", amount: 900 });
  let revision = M.mawSession(p).state.revision;
  for (let i = 0; i < 300; i++) {
    const s = M.mawSession(p).state;
    if (s.balance < 25 && !s.free) break;
    const r = M.mawSpin(p, { bet: s.free ? s.bet : 25, portalOnly: s.free > 0, revision: s.revision, request: rid() });
    assert(r.state.revision > revision || r.state.revision === s.revision + 1);
    revision = r.state.revision;
  }
  const sum = M.ledger(p, 200).concat([]).length;
  const all = M.entries.filter((e) => e.accountId === p.id);
  for (const asset of ["ARCADE-CREDITS", "TEST-CHARM"]) {
    const total = all.filter((e) => e.asset === asset).reduce((x, e) => x + e.delta, 0);
    assert.strictEqual(total, asset === "ARCADE-CREDITS" ? p.credits : p.testCharm, `${asset} ledger must equal balance`);
  }
  assert(sum > 0);
  // spin replay does not double charge
  const s0 = M.mawSession(p).state;
  if (s0.balance >= 25 || s0.free) {
    const req = rid();
    const one = M.mawSpin(p, { bet: s0.bet, portalOnly: s0.free > 0, revision: s0.revision, request: req });
    const two = M.mawSpin(p, { bet: s0.bet, portalOnly: s0.free > 0, revision: s0.revision, request: req });
    assert.deepStrictEqual(two.state, one.state);
  }
}

async function http() {
  const port = String(3400 + Math.floor(Math.random() * 200));
  const env = { ...process.env, PORT: port, DATABASE_URL_LEADERBOARD: "", ...ON, ARCADE_TEST_SEED: "1" };
  delete env.DATABASE_URL;
  delete env.NODE_ENV;
  const child = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env, stdio: "ignore" });
  const base = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/health`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 250)); }
    const get = (p, o = {}) => fetch(base + p, { redirect: "manual", ...o });
    for (const [p, text] of [["/", "UGLY ARCADE"], ["/games/insquigniation/", "InSquigniation"], ["/games/enter-the-maw/", "Enter The Maw"], ["/wallet/", "Test wallet"]]) {
      const r = await get(p); assert.strictEqual(r.status, 200, p); assert((await r.text()).includes(text), p);
    }
    assert.strictEqual((await get("/games/insquigniation")).status, 301);
    assert.strictEqual((await get("/games/unknown/")).status, 404);
    const oauth = await get("/?discord=connected");
    assert.strictEqual(oauth.status, 302);
    assert.strictEqual(oauth.headers.get("location"), "/games/insquigniation/?discord=connected");
    // zero opening, no top-up routes
    const sess = await (await get("/api/test-arcade/session")).json();
    assert.deepStrictEqual(sess.account.balances, { credits: 0, testCharm: 0 });
    for (const p of ["/api/test-arcade/topup", "/api/test-arcade/grant", "/api/test-arcade/daily", "/api/test-arcade/maw/reset"]) {
      const r = await get(p, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      assert.strictEqual(r.status, 404, `${p} must not exist`);
    }
    const cookie = (await get("/api/test-arcade/session")).headers.get("set-cookie");
    assert(!cookie || /HttpOnly/.test(cookie));
    const bad = await get("/api/test-arcade/exchange", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requestId: rid(), direction: "buy-credits", amount: 5 }) });
    assert.strictEqual(bad.status, 409, "fresh account cannot buy with no TEST-CHARM");
    const status = await (await get("/api/test-arcade/status")).json();
    assert.strictEqual(status.realValue, false);
  } finally { child.kill(); }
}

// Production-like server: flags set by mistake must still leave every test endpoint closed.
async function production() {
  const port = String(3600 + Math.floor(Math.random() * 200));
  const env = { ...process.env, PORT: port, NODE_ENV: "production", DATABASE_URL_LEADERBOARD: "", ...ON, ARCADE_TEST_SEED: "1" };
  delete env.DATABASE_URL;
  const child = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env, stdio: "ignore" });
  const base = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/health`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 250)); }
    const post = (p, body) => fetch(base + p, { method: "POST", redirect: "manual", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
    const st = await (await fetch(`${base}/api/arcade/status`)).json();
    assert.strictEqual(st.testWallet, false);
    assert.strictEqual(st.wallet.exchange, "disabled");
    assert.strictEqual(st.realValue, false);
    for (const p of ["status", "session", "ledger", "maw/session"]) assert.strictEqual((await fetch(`${base}/api/test-arcade/${p}`)).status, 404, p);
    for (const p of ["session/reset", "seed-account", "exchange", "limits", "maw/spin"]) assert.strictEqual((await post(`/api/test-arcade/${p}`, { requestId: rid(), direction: "buy-credits", amount: 5 })).status, 404, p);
    assert.strictEqual((await post("/api/arcade/maw/practice/spin", { bet: 25, buyFrenzy: true })).status, 409);
    assert.strictEqual((await post("/api/arcade/maw/practice/spin", { bet: 3 })).status, 400);
    const ok = await post("/api/arcade/maw/practice/spin", { bet: 25, state: {} });
    assert.strictEqual(ok.status, 200);
    const j = await ok.json();
    assert.strictEqual(j.state.balance, 0);
    assert.strictEqual(j.practice, true);
    assert(!ok.headers.get("set-cookie"), "practice must not set cookies");
    for (const p of ["/", "/wallet/", "/games/enter-the-maw/", "/games/insquigniation/"]) assert.strictEqual((await fetch(base + p)).status, 200, p);
    // InSquigniation API compatibility is unchanged
    const cfg = await fetch(`${base}/api/config`); assert.strictEqual(cfg.status, 200);
    const oauth = await fetch(`${base}/?discord=failed`, { redirect: "manual" });
    assert.strictEqual(oauth.headers.get("location"), "/games/insquigniation/?discord=failed");
    // no runtime dependency on the original ChatGPT-hosted site
    const dir = path.join(__dirname, "../public");
    const scan = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? scan(path.join(d, e.name)) : /\.(html|js|css)$/.test(e.name) ? [path.join(d, e.name)] : []);
    for (const f of scan(dir)) assert(!/chatgpt\.site|chatgpt\.com/i.test(fs.readFileSync(f, "utf8")), `${f} references chatgpt`);
  } finally { child.kill(); }
}

(async () => {
  unit();
  await http();
  await production();
  console.log("Arcade test passed.");
})().catch((e) => { console.error(e.stack || e.message); process.exit(1); });
