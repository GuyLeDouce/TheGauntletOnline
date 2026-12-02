# UglyDex admin bridge (Arcade side), contract v1

Implements the Arcade half of `docs/arcade/contract.md` in GuyLeDouce/UglyDex PR #128 (`feature/admin-arcade`, SHA `861faecdb8da2056b93c858d09f96b0fb6fe9767`). Code: `server/arcade/uglydex-bridge.js`, hooked in `server.js`, read-only SQL in `getInsquigniationSummaryByDiscord` (`server/db.js`).

**Status: draft, not deployed, not enabled.** Default is off: with no bridge variables set, every `/internal/uglydex/*` path answers 404.

## Endpoints (fixed, all under `/internal/uglydex/v1`)

| op | request | response |
| --- | --- | --- |
| `status` | GET `/status` | `{contract:1,service:"ugly-arcade",practice:true,exchange:"disabled",testWallet:false}` |
| `insquigniationSummary` | GET `/insquigniation/summary` | `{runs,bestScore,rank}`, integers or `null` |
| `mawPracticeSpin` | POST `/maw/practice/spin`, body `{bet,portalOnly?,state?,practice:true}` | the practice packet (same as the public `/api/arcade/maw/practice/spin`), no persistence, no value |
| `walletStatus` | GET `/wallet` | `{available:false}` |

No exchange, grant, credit, wager or balance operation exists. Anything else under the prefix is 401 (configured) or 404 (not configured).

### v1 extension: native InSquigniation practice

Four more operations, signed exactly like the first four (same header, claims, body-hash, replay and size rules; the `status` response is unchanged, so older clients see no difference):

| op | request | body |
| --- | --- | --- |
| `insquigniationPracticeActive` | GET `/insquigniation/practice/active` | empty |
| `insquigniationPracticeStart` | POST `/insquigniation/practice/start` | exactly `{}` |
| `insquigniationPracticeChoice` | POST `/insquigniation/practice/choice` | `{runId,questionId,selectedOptionId}`, `selectedOptionId` may be `null` (timeout) |
| `insquigniationPracticeAdvance` | POST `/insquigniation/practice/advance` | `{runId,action}`, action is `continue`, `cashout` or `abandon` |

UglyDex's reference `arcadeOperations` table and `verifyArcadeToken` only know the original four ops, so UglyDex must add these four entries on its side (and an Arcade without this extension answers them 401).

**Responses** follow the legacy `/api/run/{active,start,choice,advance}` shapes: `run` (same fields, `mode:"practice"`), `question` inside `run`, `feedback` after an answer (includes the correct option only then), `final`, `nextAction`, `cashoutAvailable`, `endCopy`. Every response also carries `practice:true, redeemable:false, scoreUnit:"practice points"` and a note. The `charmStack`/`charmFinal` field names are kept for shape compatibility; they are practice points. There is never a `payout`. End copy is rewritten so it does not mention $CHARM.

**Status codes:** 200 ok; 400 invalid input (unknown or extra keys, bad types, non-`{}` start body, bad option while time remains); 404 no such active run for this identity (unknown, malformed, other owner, finished, expired); 409 wrong state (answer already given, wrong question, `continue` or `cashout` while a question is open, `cashout` when not available, start while a run is active; the 409 for start returns `activeRun`); 503 store full.

**Rules (legacy, reused from `server/game-engine.js` and the verified question bank):** 15 questions from the tier plan, 60 s per question measured by the server, reward decays after a 10 s grace, dignity from no wallet is 1 so one wrong answer or timeout ends the run (half points), checkpoints 5, 8, 10, 12, 13, 14 allow cash out after a correct answer, full clear adds the clear bonus. Unlike the legacy API, the server also refuses a cash out away from a checkpoint and refuses `continue` while a question is open (so the timer cannot be reset). The answer is never sent before the question is evaluated.

**Identity and isolation:** a run belongs to the verified `sub` plus `dsc` only; browser-supplied client id, mode, score, wallet or Discord id are rejected, never read. One active run per identity. Runs live in a bounded in-memory map (2,000 live runs, 2 h maximum age, finished runs dropped immediately). The module imports no database, reward, payout, cooldown or leaderboard code; nothing is written anywhere durable, so a restart ends all practice runs and the single-replica limit applies. Each operation is one synchronous state change, so concurrent duplicate answers are serialized by the event loop: exactly one is accepted. A persistent table was deliberately not added (it needs an approved design).

## Service variables (names only)

| name | meaning |
| --- | --- |
| `UGLYDEX_BRIDGE_SECRET` | shared HMAC secret, at least 32 random characters, used for nothing else |
| `UGLYDEX_BRIDGE_KEY_ID` | expected `kid`, `[A-Za-z0-9._-]{1,64}` |
| `UGLYDEX_BRIDGE_AUDIENCE` | optional, default `ugly-arcade`; must equal UglyDex `ARCADE_BRIDGE_AUDIENCE` |

UglyDex counterparts: `ARCADE_BRIDGE_ENABLED=1`, `ARCADE_SERVICE_ORIGIN`, `ARCADE_BRIDGE_KEY_ID`, `ARCADE_BRIDGE_SECRET`, optional `ARCADE_BRIDGE_AUDIENCE`. A missing, short or malformed secret, kid or audience means the bridge is treated as not configured (404).

## Verification, in order (any failure is a generic `401 {"error":"unauthorized"}`)

1. Bridge configured, else 404.
2. Body read with a hard 4096-byte cap (413 over it). Raw request target limited to 200 characters.
3. `Authorization` exactly `UglyDex-Bridge v1.<payload>.<sig>`; token shape and base64url canonical form checked; signature compared in constant time over `"v1."+payload`.
4. Claims: exactly the 14 contract keys, no extras. `v=1`, `iss=uglydex`, `aud`, `kid`, `adm===true`, `sub` UUID (lowercase), `dsc` 17 to 20 digits, `jti` 32 lowercase hex, `iat`/`exp` safe integers with `exp>iat`, `exp-iat<=60`, `iat<=now+5`, `exp>now`.
5. `op` is one of the four names; `m` and `p` are that op's method and path **and** equal the actual method and the raw request target (so a query string, trailing slash, dot segment, encoded or doubled slash fails). `bh` equals SHA-256 of the exact raw body bytes (GET hashes empty bytes; this matches the UglyDex reference, which hashes the exact string it sends).
6. Only after all that passes is `jti` recorded. A repeat before `exp` is 401. A full cache (10,000 live nonces after purging expired) answers 503 and refuses, never accepts unchecked.

Identity (`sub`, `dsc`) comes only from the verified token. Responses are `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, no CORS headers, and over 256 KiB become a generic 502. Errors never include detail.

## Replay cache limits

In memory, per process: it is lost on restart and not shared between replicas. A token captured before a restart can be replayed until its `exp`, at most 60 seconds (UglyDex uses 30). Run a single replica, or add shared storage before scaling out. Tokens are not accepted from query strings or any other header.

## InSquigniation summary: what the numbers are

Read-only from the existing `ugly_interview_leaderboard` table, matched on `discord_user_id` = the token's `dsc`. One Discord id can own several `client_id` rows (one per browser): `runs` is the sum of `runs_total`, `bestScore` is the maximum `best_charm_ever`, `rank` is the best all-time placement using the same ordering as the public leaderboard (rows with `reward_runs_total > 0` only). The table is only written for reward-mode runs, so **`runs` counts recorded reward runs, not practice runs.** No row for that Discord id returns all `null` (never zeros); a row with no reward runs has counts and `rank:null`. The raw Discord id is never returned. No schema change, no writes. Without a database (preview) the in-memory leaderboard is used, or all `null`.

## Test evidence

Run on this branch, Node 26, 2026-12-02:

- `npm run bridge` (`scripts/uglydex-bridge-test.js`): **103 passed, 0 failed.**
  - Interop: tokens signed by the verbatim UglyDex reference `signArcadeToken` (fixture `scripts/fixtures/uglydex-arcade-contract.mts`, copy of the file at the SHA above) are accepted for all four ops; tokens from this module's signer verify with the reference `verifyArcadeToken`; `parsePracticeSpin` output is accepted; non-ASCII bodies hash identically.
  - Rejections (all 401 unless stated): no header, wrong or lowercase scheme, garbage, wrong version, other secret, tampered payload, truncated or noisy signature, wrong kid, audience, issuer, version, `adm` false or string, expired, `exp==now`, future `iat`, ttl 61 s, `exp<=iat`, float or string times, bad `jti`, `dsc`, `sub`, unknown op, op/path mismatch, wrong method claim, extra claim, token for another path or method, wrong HTTP method, query string, trailing slash, dot segment, encoded and double-slash paths, unknown path, token in query or another header, body changed or reformatted after signing, GET with body, empty POST body, oversize body (413), OPTIONS preflight (no CORS).
  - Inputs with a valid signature: null, array, malformed and empty JSON, missing or false `practice`, `buyFrenzy`, unknown keys, bad types, off-ladder bet are 400; no-bonus `portalOnly` is 409.
  - Replay: repeat rejected; rejected (tampered) request does not consume the nonce; 20 concurrent uses of one token give exactly one 200; 60 concurrent distinct requests all 200; full cache gives 503 and recovers after expiry; cache stays bounded under a 200-request flood.
  - Handlers: identity from the token only, spoofed query rejected, invalid or unknown summary values become `null`, a database error is a generic 503 with no detail, practice spin has zero balance and no cookie.
  - Config fail-closed (404 on every internal path): secret unset, 31 characters, kid unset or invalid, audience invalid, empty env; 32-character secret works; custom audience enforced.
  - End to end on the real `server.js` as a child process, `NODE_ENV=production` with test flags set: signed status, spin and summary work; guest and spoofed headers 401; `/api/test-arcade/*` 404; bridge variables unset gives 404 on all four paths; lobby, both games, wallet, health, config, the OAuth redirect and the public practice spin unchanged.
- `scripts/uglydex-practice-test.js` (run by `npm run bridge`): **32 passed, 0 failed.** Covers source isolation (no db or rewards imports), unanswered questions never contain the answer, labels and no payout key, a full 15-question clear that pays the legacy table plus bonus, out of dignity, checkpoint-only cash out, abandon, timer expiry and null answers, the decay formula, resume without resetting the timer, duplicate and post-final answers, input validation, ignored client identity and score, ownership across collector and Discord id, one run per identity, expiry, capacity (503), 1,000 identities, all `db` functions armed to throw during play, and over HTTP with reference-signed tokens: a full flow, cross-identity 404, 12 concurrent identical answers (exactly one accepted), 12 concurrent starts (one run), wrong method, path, body and query (401), malformed bodies (400), oversize (413), plus the real server in production mode with the public leaderboard unchanged afterwards.
- `scripts/uglydex-bridge-pg-test.js`: the real summary SQL against a throwaway local Postgres 16 container (not Railway): **8 passed** (sums across browsers, best placement equals the public leaderboard order, unranked row, unknown id gives nulls, malformed ids and an injection string, table byte-identical afterwards).
- Existing: `npm run check`, `smoke`, `arcade`, translation, game-logic and reward-webhook checks pass.

Not tested: a live call from the real UglyDex deployment, a shared or multi-replica replay store, the SQL against the production database (deliberately not touched), load beyond the flood test.

## Production gate (all required before enabling)

1. Cross-service review of this PR and UglyDex PR #128.
2. Merge this PR to Arcade `main` first. With no variables set it changes nothing observable except the 404 paths.
3. Generate one random secret (at least 32 characters) and choose a key id. A person sets `UGLYDEX_BRIDGE_SECRET`, `UGLYDEX_BRIDGE_KEY_ID` (and optionally the audience) on the Arcade service and the matching `ARCADE_*` values on UglyDex. Never in chat or git.
4. Keep a single replica.
5. Merge and deploy UglyDex, sign in as the admin owner, confirm `/admin/arcade` reaches the service and a practice spin works; confirm a member account still gets 404 on UglyDex.

## Rollout and rollback

Rollout: steps above. Rollback, fastest first: unset `UGLYDEX_BRIDGE_SECRET` on Arcade (all internal paths 404 at once) or unset `ARCADE_BRIDGE_ENABLED` on UglyDex; rotate by setting a new secret and key id on both services together; revert this PR as a last resort. No schema or data changes exist to undo.

## What UglyDex PR #128 supports

As of SHA 861faece, InSquigniation in UglyDex is a read-only summary page and Enter The Maw is a free practice spin. The native practice endpoints above are the Arcade half of a playable InSquigniation in UglyDex; the playable UI, the four `arcadeOperations` entries and a client that handles the responses must still be built in UglyDex. Rewards, claims, wallet scanning, cooldowns and the leaderboard are not part of it and stay in the standalone game.
