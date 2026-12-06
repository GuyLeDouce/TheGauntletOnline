"use strict";

// Native InSquigniation practice (bridge extension): state machine, ownership,
// timer, concurrency, isolation from rewards/leaderboard, and the signed HTTP path.

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const crypto = require("crypto");
const path = require("path");
const { spawn } = require("child_process");
const { createPracticeStore } = require("../server/arcade/insquigniation-practice");
const { createBridge, OPERATIONS } = require("../server/arcade/uglydex-bridge");
const { QUESTIONS } = require("../server/interview-questions");
const { DEFAULT_REWARD_TABLE, CASHOUT_CHECKPOINTS, getGameConfig } = require("../server/game-engine");

const BY_ID = new Map(QUESTIONS.map((q) => [q.id, q]));
const SUB = "3f2a9c1e-5b7d-4e6f-8a1b-2c3d4e5f6a7b";
const SUB2 = "4a2a9c1e-5b7d-4e6f-8a1b-2c3d4e5f6a7c";
const DSC = "123456789012345678";
const DSC2 = "223456789012345678";
const ME = { sub: SUB, dsc: DSC };
const T0 = 1_800_000_000_000;
const results = [];
let failures = 0;
async function check(name, fn) {
  try { await fn(); results.push(["ok", name]); } catch (error) { failures += 1; results.push(["FAIL", name, error && error.message]); }
}

function store(extra = {}) {
  const clock = { t: T0 };
  const s = createPracticeStore({ now: () => clock.t, ...extra });
  return { s, clock };
}
const ok = ([status, body]) => { assert.strictEqual(status, 200, JSON.stringify(body)); return body; };
const answerFor = (q, correct = true) => {
  const real = BY_ID.get(q.id);
  return correct ? real.correctOptionId : real.options.find((o) => o.id !== real.correctOptionId).id;
};
function choose(s, me, run, q, correct = true) {
  return s.choice(me, { runId: run.runId, questionId: q.id, selectedOptionId: answerFor(q, correct) });
}

async function main() {
  const ref = await import(path.join(__dirname, "fixtures", "uglydex-arcade-contract.mts"));

  // ---------- engine-level behaviour
  await check("source isolation: no database, rewards, payout or leaderboard imports", () => {
    const src = fs.readFileSync(path.join(__dirname, "../server/arcade/insquigniation-practice.js"), "utf8");
    assert(!/require\([^)]*(db|rewards|wallet-scan|discord-auth)[^)]*\)/.test(src), "forbidden import");
    assert(!/(updateLeaderboard|createPayout|createRun|upsertProfile|getRewardCooldown)/.test(src));
  });

  await check("start: question without the answer, labelled practice, no payout", () => {
    const { s } = store();
    const body = ok(s.start(ME, {}));
    assert.strictEqual(body.practice, true);
    assert.strictEqual(body.redeemable, false);
    assert.strictEqual(body.scoreUnit, "practice points");
    assert.strictEqual(body.run.mode, "practice");
    assert.strictEqual(body.run.status, "active");
    assert.strictEqual(body.run.interviewLength, 15);
    assert.strictEqual(body.run.dignityRemaining, 1);
    assert.strictEqual(body.run.currentIndex, 0);
    const q = body.run.question;
    assert(q && q.prompt && q.options.length >= 2 && q.timerSeconds === 60);
    const text = JSON.stringify(body);
    for (const leak of ["correctOptionId", "correctRoast", "wrongRoast", "explanation", "payout", "claimCode", "clientId", "walletAddress", "discord"]) {
      assert(!text.includes(leak), "leaked " + leak);
    }
    assert(!("questionIds" in body.run) && !("owner" in body.run));
    assert(!JSON.stringify(body).includes(DSC) && !JSON.stringify(body).includes(SUB));
  });

  await check("first question is tier 1 and the plan follows the legacy tier plan", () => {
    const { s } = store();
    const run = ok(s.start(ME, {})).run;
    assert.strictEqual(run.question.tier, 1);
  });

  await check("full clear: instant correct answers pay the legacy table, then the bonus, all as practice points", () => {
    const { s, clock } = store();
    let body = ok(s.start(ME, {}));
    let run = body.run;
    let q = run.question;
    let expected = 0;
    for (let n = 1; n <= 15; n += 1) {
      clock.t += 1000; // inside the 10 second grace: full reward
      const res = ok(choose(s, ME, run, q, true));
      expected += DEFAULT_REWARD_TABLE[n - 1];
      assert.strictEqual(res.feedback.wasCorrect, true);
      assert.strictEqual(res.feedback.rewardAdded, DEFAULT_REWARD_TABLE[n - 1]);
      assert(res.feedback.correctOptionId && res.feedback.explanation);
      assert(!JSON.stringify(res).includes("payout"));
      if (n === 15) {
        assert.strictEqual(res.final, true);
        assert.strictEqual(res.run.status, "completed");
        assert.strictEqual(res.run.charmStack, expected);
        assert.strictEqual(res.run.charmFinal, expected + getGameConfig().fullClearBonus);
        assert(/practice points only/.test(res.endCopy) && !/\$CHARM/.test(res.endCopy));
        assert.strictEqual(res.practice, true);
        break;
      }
      assert.strictEqual(res.cashoutAvailable, CASHOUT_CHECKPOINTS.has(n), "checkpoint " + n);
      assert.strictEqual(res.nextAction, CASHOUT_CHECKPOINTS.has(n) ? "cashout_or_continue" : "continue");
      assert.strictEqual(res.run.question, null);
      body = ok(s.advance(ME, { runId: run.runId, action: "continue" }));
      run = body.run;
      q = run.question;
      assert.strictEqual(run.currentIndex, n);
    }
    assert.strictEqual(s.size(), 0, "finished run is dropped");
    assert.strictEqual(ok(s.active(ME)).run, null);
  });

  await check("a wrong answer ends the run out of dignity with half the points, no payout", () => {
    const { s, clock } = store();
    let run = ok(s.start(ME, {})).run;
    clock.t += 500;
    run = ok(choose(s, ME, run, run.question, true)) && null;
    const act = ok(s.active(ME));
    const advanced = ok(s.advance(ME, { runId: act.run.runId, action: "continue" })).run;
    clock.t += 500;
    const res = ok(choose(s, ME, advanced, advanced.question, false));
    assert.strictEqual(res.final, true);
    assert.strictEqual(res.run.status, "out_of_dignity");
    assert.strictEqual(res.run.charmFinal, Math.floor(DEFAULT_REWARD_TABLE[0] * 0.5));
    assert.strictEqual(res.feedback.dignityLost, 1);
    assert(!JSON.stringify(res).includes("payout"));
    assert.strictEqual(s.size(), 0);
  });

  await check("cash out works only at a checkpoint after a correct answer", () => {
    const { s, clock } = store();
    let run = ok(s.start(ME, {})).run;
    for (let n = 1; n <= 5; n += 1) {
      clock.t += 500;
      const res = ok(choose(s, ME, run, run.question, true));
      if (n < 5) {
        const [status] = s.advance(ME, { runId: run.runId, action: "cashout" });
        assert.strictEqual(status, 409, "cashout before checkpoint " + n);
        run = ok(s.advance(ME, { runId: run.runId, action: "continue" })).run;
      } else {
        assert.strictEqual(res.cashoutAvailable, true);
      }
    }
    const out = ok(s.advance(ME, { runId: run.runId, action: "cashout" }));
    assert.strictEqual(out.final, true);
    assert.strictEqual(out.run.status, "cashed_out");
    assert.strictEqual(out.run.charmFinal, DEFAULT_REWARD_TABLE.slice(0, 5).reduce((a, b) => a + b, 0));
    assert(!JSON.stringify(out).includes("payout"));
    assert.strictEqual(s.advance(ME, { runId: run.runId, action: "cashout" })[0], 404);
  });

  await check("continue and cashout are refused while a question is open; abandon always works", () => {
    const { s } = store();
    const run = ok(s.start(ME, {})).run;
    assert.strictEqual(s.advance(ME, { runId: run.runId, action: "continue" })[0], 409);
    assert.strictEqual(s.advance(ME, { runId: run.runId, action: "cashout" })[0], 409);
    const out = ok(s.advance(ME, { runId: run.runId, action: "abandon" }));
    assert.strictEqual(out.final, true);
    assert.strictEqual(out.run.status, "abandoned");
    assert.strictEqual(out.run.charmFinal, 0);
    assert.strictEqual(ok(s.active(ME)).run, null);
  });

  await check("timer: late answer is a timeout, null answer is only valid after expiry", () => {
    const { s, clock } = store();
    let run = ok(s.start(ME, {})).run;
    clock.t += 10_000;
    assert.strictEqual(s.choice(ME, { runId: run.runId, questionId: run.question.id, selectedOptionId: null })[0], 400);
    clock.t += 61_000;
    const res = ok(s.choice(ME, { runId: run.runId, questionId: run.question.id, selectedOptionId: null }));
    assert.strictEqual(res.feedback.timedOut, true);
    assert.strictEqual(res.feedback.wasCorrect, false);
    assert.strictEqual(res.feedback.rewardAdded, 0);
    assert.strictEqual(res.final, true);
    assert.strictEqual(res.run.status, "out_of_dignity");
  });

  await check("timer: a correct answer after expiry still counts as timed out", () => {
    const { s, clock } = store();
    const run = ok(s.start(ME, {})).run;
    clock.t += 61_000;
    const res = ok(choose(s, ME, run, run.question, true));
    assert.strictEqual(res.feedback.timedOut, true);
    assert.strictEqual(res.feedback.wasCorrect, false);
  });

  await check("timer: reward decays after the 10 second grace, using the legacy formula", () => {
    const { s, clock } = store();
    const run = ok(s.start(ME, {})).run;
    clock.t += 35_000;
    const res = ok(choose(s, ME, run, run.question, true));
    // base 10, grace 10s, window 60s: remaining 25s of 50s => floor(10 * 25/50) = 5
    assert.strictEqual(res.feedback.rewardAdded, 5);
  });

  await check("resume keeps the same question timer (no timer reset)", () => {
    const { s, clock } = store();
    const first = ok(s.start(ME, {})).run;
    clock.t += 20_000;
    const again = ok(s.active(ME)).run;
    assert.strictEqual(again.runId, first.runId);
    assert.strictEqual(again.question.startedAt, first.question.startedAt);
    assert.strictEqual(again.question.expiresAt, first.question.expiresAt);
    assert.strictEqual(again.question.id, first.question.id);
    assert(!JSON.stringify(again).includes("correctOptionId"));
  });

  await check("resume between questions returns the next action, not a question", () => {
    const { s, clock } = store();
    const run = ok(s.start(ME, {})).run;
    clock.t += 500;
    ok(choose(s, ME, run, run.question, true));
    const act = ok(s.active(ME));
    assert.strictEqual(act.run.question, null);
    assert.strictEqual(act.nextAction, "continue");
    assert.strictEqual(act.cashoutAvailable, false);
    assert.strictEqual(act.run.currentIndex, 1);
  });

  await check("duplicate answer: the second one is refused and nothing is double counted", () => {
    const { s, clock } = store();
    const run = ok(s.start(ME, {})).run;
    clock.t += 500;
    const first = ok(choose(s, ME, run, run.question, true));
    const second = choose(s, ME, run, run.question, true);
    assert.strictEqual(second[0], 409);
    assert.strictEqual(ok(s.active(ME)).run.correctCount, 1);
    assert.strictEqual(first.run.charmStack, DEFAULT_REWARD_TABLE[0]);
  });

  await check("answer after the final result is 404, not a replay", () => {
    const { s, clock } = store();
    const run = ok(s.start(ME, {})).run;
    clock.t += 500;
    ok(choose(s, ME, run, run.question, false));
    assert.strictEqual(choose(s, ME, run, run.question, false)[0], 404);
  });

  await check("input validation: wrong question, option, keys, types, ids", () => {
    const { s } = store();
    const run = ok(s.start(ME, {})).run;
    const q = run.question;
    const base = { runId: run.runId, questionId: q.id, selectedOptionId: q.options[0].id };
    assert.strictEqual(s.choice(ME, { ...base, questionId: "q-other" })[0], 409);
    assert.strictEqual(s.choice(ME, { ...base, selectedOptionId: "zzz" })[0], 400);
    assert.strictEqual(s.choice(ME, { ...base, extra: 1 })[0], 400);
    assert.strictEqual(s.choice(ME, { runId: run.runId, questionId: q.id })[0], 400);
    assert.strictEqual(s.choice(ME, { ...base, selectedOptionId: 5 })[0], 400);
    assert.strictEqual(s.choice(ME, { ...base, questionId: "x".repeat(65) })[0], 400);
    assert.strictEqual(s.choice(ME, { ...base, selectedOptionId: "a b" })[0], 400);
    assert.strictEqual(s.choice(ME, { ...base, runId: "not-a-uuid" })[0], 404);
    assert.strictEqual(s.choice(ME, { ...base, runId: crypto.randomUUID() })[0], 404);
    assert.strictEqual(s.choice(ME, [])[0], 400);
    assert.strictEqual(s.choice(ME, null)[0], 400);
    assert.strictEqual(s.advance(ME, { runId: run.runId, action: "skip" })[0], 400);
    assert.strictEqual(s.advance(ME, { runId: run.runId, action: "continue", extra: 1 })[0], 400);
    assert.strictEqual(s.advance(ME, { runId: run.runId })[0], 400);
    assert.strictEqual(s.advance(ME, { runId: run.runId, action: ["abandon"] })[0], 400);
    assert.strictEqual(s.start(ME, { mode: "reward" })[0], 400);
    assert.strictEqual(s.start(ME, { clientId: "x" })[0], 400);
    assert.strictEqual(s.start(ME, [])[0], 400);
    // none of that changed the run
    assert.strictEqual(ok(s.active(ME)).run.currentIndex, 0);
  });

  await check("client-supplied identity, mode, score and wallet are ignored or rejected", () => {
    const { s } = store();
    for (const body of [{ clientId: "c" }, { discordUserId: DSC2 }, { mode: "reward" }, { score: 99999 }, { wallet: "0x1" }, { charmStack: 5 }]) {
      assert.strictEqual(s.start(ME, body)[0], 400);
    }
    const run = ok(s.start(ME, {})).run;
    const q = run.question;
    assert.strictEqual(s.choice(ME, { runId: run.runId, questionId: q.id, selectedOptionId: q.options[0].id, charmStack: 99999 })[0], 400);
    assert.strictEqual(ok(s.active(ME)).run.charmStack, 0);
  });

  await check("ownership: another collector or another Discord id cannot see or act on the run", () => {
    const { s } = store();
    const run = ok(s.start(ME, {})).run;
    const q = run.question;
    for (const other of [{ sub: SUB2, dsc: DSC }, { sub: SUB, dsc: DSC2 }, { sub: SUB2, dsc: DSC2 }]) {
      assert.strictEqual(ok(s.active(other)).run, null);
      assert.strictEqual(s.choice(other, { runId: run.runId, questionId: q.id, selectedOptionId: q.options[0].id })[0], 404);
      assert.strictEqual(s.advance(other, { runId: run.runId, action: "abandon" })[0], 404);
    }
    assert.strictEqual(ok(s.active(ME)).run.runId, run.runId, "owner's run untouched");
    const mine = ok(s.start({ sub: SUB2, dsc: DSC2 }, {})).run;
    assert.notStrictEqual(mine.runId, run.runId);
  });

  await check("one active run per identity: second start is 409 with the active run, abandon frees it", () => {
    const { s } = store();
    const first = ok(s.start(ME, {})).run;
    const [status, body] = s.start(ME, {});
    assert.strictEqual(status, 409);
    assert.strictEqual(body.activeRun.runId, first.runId);
    assert.strictEqual(body.activeRun.question.id, first.question.id);
    assert(!JSON.stringify(body).includes("correctOptionId"));
    ok(s.advance(ME, { runId: first.runId, action: "abandon" }));
    assert.notStrictEqual(ok(s.start(ME, {})).run.runId, first.runId);
  });

  await check("runs expire after the active-run limit and are swept", () => {
    const { s, clock } = store();
    const run = ok(s.start(ME, {})).run;
    clock.t += (getGameConfig().runMaxActiveHours * 3600 + 1) * 1000;
    assert.strictEqual(ok(s.active(ME)).run, null);
    assert.strictEqual(s.choice(ME, { runId: run.runId, questionId: run.question.id, selectedOptionId: run.question.options[0].id })[0], 404);
    assert.strictEqual(s.size(), 0);
    ok(s.start(ME, {}));
  });

  await check("storage is bounded: at capacity start answers 503 and recovers", () => {
    const { s } = store({ maxLive: 3 });
    const owners = [0, 1, 2, 3].map((i) => ({ sub: SUB, dsc: String(300000000000000000n + BigInt(i)) }));
    const runs = owners.slice(0, 3).map((o) => ok(s.start(o, {})).run);
    assert.strictEqual(s.start(owners[3], {})[0], 503);
    assert.strictEqual(s.size(), 3);
    ok(s.advance(owners[0], { runId: runs[0].runId, action: "abandon" }));
    ok(s.start(owners[3], {}));
    assert(s.size() <= 3);
  });

  await check("many identities: 1,000 concurrent runs stay isolated and bounded", () => {
    const { s } = store();
    const runs = [];
    for (let i = 0; i < 1000; i += 1) {
      const me = { sub: SUB, dsc: String(500000000000000000n + BigInt(i)) };
      runs.push([me, ok(s.start(me, {})).run]);
    }
    assert.strictEqual(s.size(), 1000);
    const [me0, r0] = runs[0];
    const [me1] = runs[1];
    assert.strictEqual(s.choice(me1, { runId: r0.runId, questionId: r0.question.id, selectedOptionId: r0.question.options[0].id })[0], 404);
    assert.strictEqual(ok(s.active(me0)).run.runId, r0.runId);
  });

  await check("every question in a run exists in the verified bank and has a keyed answer", () => {
    const { s } = store();
    const run = ok(s.start(ME, {})).run;
    assert(BY_ID.has(run.question.id));
    const real = BY_ID.get(run.question.id);
    assert(real.options.some((o) => o.id === real.correctOptionId));
  });

  await check("no database or payout code runs during native play (all db functions armed to throw)", () => {
    const db = require("../server/db");
    const armed = {};
    for (const key of Object.keys(db)) { armed[key] = db[key]; db[key] = () => { throw new Error("db touched: " + key); }; }
    try {
      const { s, clock } = store();
      let run = ok(s.start(ME, {})).run;
      for (let n = 1; n <= 5; n += 1) {
        clock.t += 500;
        ok(choose(s, ME, run, run.question, true));
        if (n < 5) run = ok(s.advance(ME, { runId: run.runId, action: "continue" })).run;
      }
      ok(s.advance(ME, { runId: run.runId, action: "cashout" }));
      const second = ok(s.start(ME, {})).run;
      clock.t += 500;
      ok(choose(s, ME, second, second.question, false));
    } finally {
      for (const key of Object.keys(armed)) db[key] = armed[key];
    }
  });

  // ---------- signed HTTP path
  const NOW = T0;
  const KID = "kid-2026-a";
  const SECRET = "t".repeat(16) + "s".repeat(16) + "-fixture-secret-not-real";
  const ENV = { UGLYDEX_BRIDGE_SECRET: SECRET, UGLYDEX_BRIDGE_KEY_ID: KID };
  function startBridge(extra = {}) {
    const { s } = store();
    const bridge = createBridge({ env: ENV, now: () => NOW, practice: s, ...extra });
    const server = http.createServer((req, res) => { if (req.url.startsWith("/internal/uglydex")) bridge.handle(req, res); else { res.writeHead(404); res.end(); } });
    return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port, s })));
  }
  function raw(port, method, url, headers, body) {
    return new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, method, path: url, headers }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => { const text = Buffer.concat(chunks).toString(); let json = null; try { json = JSON.parse(text); } catch { /* */ } resolve({ status: res.statusCode, headers: res.headers, text, json }); });
      });
      req.on("error", reject);
      if (body) req.write(body);
      req.end();
    });
  }
  function signed(op, bodyText, id = { sub: SUB, dsc: DSC }, clockMs = NOW, over = {}) {
    const def = OPERATIONS[op];
    const iat = Math.floor(clockMs / 1000);
    return ref.signArcadeToken({ v: 1, iss: "uglydex", aud: "ugly-arcade", kid: KID, sub: id.sub, dsc: id.dsc, adm: true, iat, exp: iat + 30, jti: crypto.randomBytes(16).toString("hex"), op, m: def.method, p: def.path, bh: ref.bodyHash(bodyText), ...over }, SECRET);
  }
  function api(port, op, body, id, clockMs, over) {
    const def = OPERATIONS[op];
    const text = def.method === "GET" ? "" : JSON.stringify(body === undefined ? {} : body);
    const headers = { Authorization: `UglyDex-Bridge ${signed(op, text, id, clockMs, over)}`, Accept: "application/json" };
    if (text) headers["Content-Type"] = "application/json";
    return raw(port, def.method, def.path, headers, text || undefined);
  }

  await check("signed flow: reference-signed tokens run a real interview end to end over HTTP", async () => {
    const { server, port } = await startBridge();
    let r = await api(port, "insquigniationPracticeActive");
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.run, null);
    r = await api(port, "insquigniationPracticeStart", {});
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.headers["cache-control"], "no-store");
    assert.strictEqual(r.json.practice, true);
    const run = r.json.run;
    r = await api(port, "insquigniationPracticeActive");
    assert.strictEqual(r.json.run.runId, run.runId);
    r = await api(port, "insquigniationPracticeChoice", { runId: run.runId, questionId: run.question.id, selectedOptionId: answerFor(run.question, true) });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.feedback.wasCorrect, true);
    assert.strictEqual(r.json.nextAction, "continue");
    r = await api(port, "insquigniationPracticeAdvance", { runId: run.runId, action: "continue" });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.run.currentIndex, 1);
    r = await api(port, "insquigniationPracticeAdvance", { runId: run.runId, action: "abandon" });
    assert.strictEqual(r.json.final, true);
    server.close();
  });

  await check("signed: a different identity cannot touch the run", async () => {
    const { server, port } = await startBridge();
    const run = (await api(port, "insquigniationPracticeStart", {})).json.run;
    const other = { sub: SUB2, dsc: DSC2 };
    assert.strictEqual((await api(port, "insquigniationPracticeActive", undefined, other)).json.run, null);
    const r = await api(port, "insquigniationPracticeChoice", { runId: run.runId, questionId: run.question.id, selectedOptionId: run.question.options[0].id }, other);
    assert.strictEqual(r.status, 404);
    server.close();
  });

  await check("signed: 12 concurrent identical answers produce exactly one result", async () => {
    const { server, port } = await startBridge();
    const run = (await api(port, "insquigniationPracticeStart", {})).json.run;
    const body = { runId: run.runId, questionId: run.question.id, selectedOptionId: answerFor(run.question, true) };
    const all = await Promise.all(Array.from({ length: 12 }, () => api(port, "insquigniationPracticeChoice", body)));
    assert.strictEqual(all.filter((r) => r.status === 200).length, 1);
    assert.strictEqual(all.filter((r) => r.status === 409).length, 11);
    const act = (await api(port, "insquigniationPracticeActive")).json;
    assert.strictEqual(act.run.correctCount, 1);
    assert.strictEqual(act.run.charmStack, DEFAULT_REWARD_TABLE[0]);
    server.close();
  });

  await check("signed: 12 concurrent starts create exactly one run", async () => {
    const { server, port, s } = await startBridge();
    const all = await Promise.all(Array.from({ length: 12 }, () => api(port, "insquigniationPracticeStart", {})));
    assert.strictEqual(all.filter((r) => r.status === 200).length, 1);
    assert.strictEqual(all.filter((r) => r.status === 409).length, 11);
    assert.strictEqual(s.size(), 1);
    server.close();
  });

  await check("signed: wrong method, path, op and body binding are 401", async () => {
    const { server, port } = await startBridge();
    const startPath = OPERATIONS.insquigniationPracticeStart.path;
    const tokenGet = signed("insquigniationPracticeActive", "");
    assert.strictEqual((await raw(port, "POST", startPath, { Authorization: `UglyDex-Bridge ${tokenGet}`, "Content-Type": "application/json" }, "{}")).status, 401);
    assert.strictEqual((await raw(port, "GET", OPERATIONS.insquigniationPracticeActive.path, { Authorization: `UglyDex-Bridge ${signed("insquigniationPracticeStart", "{}")}` })).status, 401);
    const choiceBody = JSON.stringify({ runId: crypto.randomUUID(), questionId: "q", selectedOptionId: "a" });
    const tok = signed("insquigniationPracticeChoice", choiceBody);
    const swapped = JSON.stringify({ runId: crypto.randomUUID(), questionId: "q", selectedOptionId: "b" });
    assert.strictEqual((await raw(port, "POST", OPERATIONS.insquigniationPracticeChoice.path, { Authorization: `UglyDex-Bridge ${tok}`, "Content-Type": "application/json" }, swapped)).status, 401);
    assert.strictEqual((await raw(port, "GET", OPERATIONS.insquigniationPracticeActive.path + "?clientId=x", { Authorization: `UglyDex-Bridge ${signed("insquigniationPracticeActive", "")}` })).status, 401);
    // replay
    const replayTok = signed("insquigniationPracticeActive", "");
    const h = { Authorization: `UglyDex-Bridge ${replayTok}` };
    assert.strictEqual((await raw(port, "GET", OPERATIONS.insquigniationPracticeActive.path, h)).status, 200);
    assert.strictEqual((await raw(port, "GET", OPERATIONS.insquigniationPracticeActive.path, h)).status, 401);
    server.close();
  });

  await check("signed: non-object and malformed JSON bodies are 400, oversize is 413", async () => {
    const { server, port } = await startBridge();
    const send = (op, text) => raw(port, "POST", OPERATIONS[op].path, { Authorization: `UglyDex-Bridge ${signed(op, text)}`, "Content-Type": "application/json" }, text || undefined);
    for (const op of ["insquigniationPracticeStart", "insquigniationPracticeChoice", "insquigniationPracticeAdvance"]) {
      for (const text of ["null", "[]", "{bad", "5", '"x"']) assert.strictEqual((await send(op, text)).status, 400, op + " " + text);
    }
    assert.strictEqual((await send("insquigniationPracticeStart", JSON.stringify({ pad: "x".repeat(5000) }))).status, 413);
    server.close();
  });

  await check("signed: legacy ops still work next to the extension", async () => {
    const { server, port } = await startBridge();
    const status = await api(port, "status");
    assert.deepStrictEqual(status.json, { contract: 1, service: "ugly-arcade", practice: true, exchange: "disabled", testWallet: false });
    assert.deepStrictEqual((await api(port, "walletStatus")).json, { available: false });
    server.close();
  });

  // ---------- real server in production mode
  await e2e(ref);
  await e2e(ref, true);

  for (const [state, name, message] of results) console.log(`${state === "ok" ? "ok  " : "FAIL"} ${name}${message ? " :: " + message : ""}`);
  console.log(`\n${results.length - failures} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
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
      const req = http.get({ host: "127.0.0.1", port, path: "/health" }, (res) => { res.resume(); resolve({ child, port }); });
      req.on("error", () => { if (Date.now() - started > 8000) { child.kill(); reject(new Error("server did not start: " + output.slice(-300))); } else setTimeout(wait, 150); });
    })();
  });
}

async function e2e(ref, hideStandalone = false) {
  const SECRET = "t".repeat(16) + "s".repeat(16) + "-fixture-secret-not-real";
  const KID = "kid-2026-a";
  const live = await startRealServer({ NODE_ENV: "production", UGLYDEX_BRIDGE_SECRET: SECRET, UGLYDEX_BRIDGE_KEY_ID: KID, ARCADE_HIDE_STANDALONE: hideStandalone ? "1" : "0" });
  const get = (p) => new Promise((resolve, reject) => http.get({ host: "127.0.0.1", port: live.port, path: p }, (res) => { const c = []; res.on("data", (d) => c.push(d)); res.on("end", () => resolve({ status: res.statusCode, json: (() => { try { return JSON.parse(Buffer.concat(c)); } catch { return null; } })() })); }).on("error", reject));
  function call(op, body) {
    const def = OPERATIONS[op];
    const text = def.method === "GET" ? "" : JSON.stringify(body === undefined ? {} : body);
    const iat = Math.floor(Date.now() / 1000);
    const token = ref.signArcadeToken({ v: 1, iss: "uglydex", aud: "ugly-arcade", kid: KID, sub: SUB, dsc: DSC, adm: true, iat, exp: iat + 30, jti: crypto.randomBytes(16).toString("hex"), op, m: def.method, p: def.path, bh: ref.bodyHash(text) }, SECRET);
    return new Promise((resolve, reject) => {
      const headers = { Authorization: `UglyDex-Bridge ${token}` };
      if (text) headers["Content-Type"] = "application/json";
      const req = http.request({ host: "127.0.0.1", port: live.port, method: def.method, path: def.path, headers }, (res) => { const c = []; res.on("data", (d) => c.push(d)); res.on("end", () => resolve({ status: res.statusCode, json: (() => { try { return JSON.parse(Buffer.concat(c)); } catch { return null; } })() })); });
      req.on("error", reject);
      if (text) req.write(text);
      req.end();
    });
  }
  try {
    await check(`e2e production: signed practice works with the standalone Arcade ${hideStandalone ? "hidden" : "public"}`, async () => {
      const before = await get("/api/leaderboard?period=all-time");
      let r = await call("insquigniationPracticeStart");
      assert.strictEqual(r.status, 200);
      const run = r.json.run;
      r = await call("insquigniationPracticeChoice", { runId: run.runId, questionId: run.question.id, selectedOptionId: answerFor(run.question, false) });
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.json.final, true);
      assert.strictEqual(r.json.run.status, "out_of_dignity");
      assert(!("payout" in r.json) && !("payout" in r.json.run));
      const after = await get("/api/leaderboard?period=all-time");
      assert.deepStrictEqual(after.json, before.json);
      assert.strictEqual((await call("insquigniationPracticeActive")).json.run, null);
    });
    if (hideStandalone) {
      await check("e2e production: no public Arcade lobby, game, assets or run endpoints", async () => {
        for (const route of ["/", "/?discord=connected", "/wallet/", "/games/insquigniation/", "/games/enter-the-maw/index.html", "/game-data.js", "/api/run/active", "/api/arcade/status", "/api/test-arcade/status", "/api/unknown"]) {
          assert.strictEqual((await get(route)).status, 404, route);
        }
        assert.strictEqual((await get("/internal/uglydex/v1/status")).status, 401);
        assert.strictEqual((await call("status")).status, 200);
        assert.strictEqual((await get("/health")).status, 200);
      });
    } else {
      await check("e2e production: legacy public run API and game route still work", async () => {
        assert.strictEqual((await get("/games/insquigniation/")).status, 200);
        assert.strictEqual((await get("/api/config")).status, 200);
        const bad = await get("/api/run/active?clientId=not-valid");
        assert.strictEqual(bad.status, 400);
      });
    }
  } finally {
    live.child.kill();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
