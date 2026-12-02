"use strict";

// Runs the real summary SQL against a throwaway Postgres (never production).
// Usage: DATABASE_URL_LEADERBOARD=postgres://... PGSSL=false node scripts/uglydex-bridge-pg-test.js
const assert = require("assert");
if (!process.env.DATABASE_URL_LEADERBOARD) { console.log("skipped: no DATABASE_URL_LEADERBOARD"); process.exit(0); }
if (/railway|rlwy/i.test(process.env.DATABASE_URL_LEADERBOARD)) { console.error("refusing to run against a Railway database"); process.exit(1); }
const { Pool } = require("pg");
const db = require("../server/db");

async function main() {
  await db.ensureDbReady();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL_LEADERBOARD, ssl: false });
  await pool.query("DELETE FROM ugly_interview_leaderboard");
  const A = "111111111111111111", B = "222222222222222222", C = "333333333333333333", NONE = "444444444444444444", PRACTICE_ONLY = "555555555555555555";
  const insert = (client, discord, runs, rewardRuns, best, clears, q = 5, charm = 0) => pool.query(
    `INSERT INTO ugly_interview_leaderboard (client_id, discord_user_id, runs_total, reward_runs_total, best_charm_ever, full_clears, best_question_reached, total_charm_earned) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [client, discord, runs, rewardRuns, best, clears, q, charm]);
  await insert("c1", A, 3, 3, 500, 1);            // best: 1 clear -> placement 1
  await insert("c2", B, 2, 2, 900, 0);            // 0 clears, best 900 -> placement 2
  await insert("c3", C, 5, 5, 400, 0);            // placement 3
  await insert("c4", A, 4, 4, 950, 0);            // second browser for A, placement below c1
  await insert("c5", PRACTICE_ONLY, 6, 0, 0, 0);  // no reward runs: unranked
  const snapshot = async () => (await pool.query("SELECT md5(string_agg(t::text, '|' ORDER BY client_id)) AS h, count(*)::int AS n FROM ugly_interview_leaderboard t")).rows[0];
  const before = await snapshot();
  const get = (id) => db.getInsquigniationSummaryByDiscord(id);

  const results = [];
  const t = async (name, fn) => { await fn(); results.push(name); };
  await t("sums runs across browsers, max best score, best placement", async () => {
    assert.deepStrictEqual(await get(A), { runs: 7, bestScore: 950, rank: 1 });
  });
  await t("rank follows the public leaderboard order", async () => {
    const lb = await db.getLeaderboard("all-time", 100);
    const place = (d) => Math.min(...lb.entries.filter((e) => e.discordUserId === d).map((e) => e.placement));
    for (const id of [A, B, C]) assert.strictEqual((await get(id)).rank, place(id), id);
    assert.deepStrictEqual(await get(B), { runs: 2, bestScore: 900, rank: lb.entries.findIndex((e) => e.discordUserId === B) + 1 });
  });
  await t("a row with no reward runs has counts but a null rank", async () => {
    assert.deepStrictEqual(await get(PRACTICE_ONLY), { runs: 6, bestScore: 0, rank: null });
  });
  await t("unknown Discord id returns all nulls, not zeros", async () => {
    assert.deepStrictEqual(await get(NONE), { runs: null, bestScore: null, rank: null });
  });
  await t("malformed ids never reach SQL", async () => {
    for (const bad of ["", "abc", "1 OR 1=1", "1".repeat(40), null, undefined, 123456789012345678]) {
      assert.deepStrictEqual(await get(bad), { runs: null, bestScore: null, rank: null }, String(bad));
    }
  });
  await t("injection attempt returns nothing and changes nothing", async () => {
    assert.deepStrictEqual(await get("1'; DELETE FROM ugly_interview_leaderboard;--"), { runs: null, bestScore: null, rank: null });
  });
  await t("read-only: the table is byte-identical afterwards", async () => {
    const after = await snapshot();
    assert.deepStrictEqual(after, before);
  });
  await t("integers only", async () => {
    const s = await get(A);
    for (const v of Object.values(s)) assert(Number.isSafeInteger(v));
  });
  await pool.end();
  results.forEach((r) => console.log("ok  " + r));
  console.log(`\n${results.length} passed`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
