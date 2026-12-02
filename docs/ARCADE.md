# UGLY ARCADE

Home of the Squigs Online Games. Nothing here touches UglyDex, the original Enter the Maw site, real CHARM, or the existing database.

## Production behaviour (default, no flags)

- Lobby, InSquigniation (unchanged gameplay, auth, rewards, leaderboard and API) and Enter The Maw **free practice**.
- Practice has no wallet, no balance, no credits, no CHARM and no prizes. `POST /api/arcade/maw/practice/spin` runs the public engine once and returns a result in "practice points"; it never debits or credits anything, sets no cookie and stores nothing. The browser sends back its own bonus state, which the server clamps. Buying the Feeding Frenzy is refused. Rate limit: 120 spins per minute per IP.
- `/wallet/` shows the wallet as unavailable and the exchange controls disabled, with the reason.
- `GET /api/arcade/status` is the only status endpoint. In production it reports `testWallet:false`, `exchange:"disabled"`.
- The test ledger fails closed. `/api/test-arcade/*` answers 404 (every method, including status) unless **all** hold: `ARCADE_TEST_EXCHANGE=1`; none of `DATABASE_URL`, `DATABASE_URL_LEADERBOARD`, `DISCORD_CLIENT_SECRET`, `ALCHEMY_API_KEY`, `ADMIN_SECRET` is set; `ARCADE_PRODUCTION` is not `1`; `NODE_ENV` is not `production`. The production service has a database and credentials, so it cannot enable it even by accident. Tests start a production-mode server with the flag set and assert every test route is 404.

The sections below that mention the test wallet describe the isolated local mode only.

## Routes

| Route | What |
| --- | --- |
| `/` | Arcade lobby (two game cards, shared header, account context) |
| `/games/insquigniation/` | The existing Gauntlet game, unchanged behaviour. `/games/insquigniation` redirects (301) to the slash form |
| `/games/enter-the-maw/` | Enter The Maw: free practice in production; test wallet mode only when the isolated test ledger is on |
| `/wallet/` | Wallet status (production: unavailable, exchange disabled); test wallet UI only in isolated test mode |
| `/?discord=...` | 302 to `/games/insquigniation/?discord=...` so existing Discord OAuth callbacks keep working. The OAuth redirect URI and `/api/*` contracts are untouched |
| `/api/arcade/status`, `/api/arcade/maw/practice/spin` | Public status and practice-only spin |
| `/api/test-arcade/*` | Test ledger API (404 unless the isolated test mode is on; never in production) |

Unknown `/games/<slug>/` returns 404. Adding a game is one slug in `ARCADE_GAME_SLUGS` in `server.js`, a folder in `public/games/`, and a card in the lobby.

## Demo flow

1. Start with `ARCADE_TEST_EXCHANGE=1 ARCADE_TEST_SEED=1 node server.js`.
2. Open the lobby. The header shows 0 arcade credits and 0 TEST-CHARM.
3. Open Enter The Maw: Spin is blocked and a notice points to the wallet.
4. In `/wallet/` choose "Use the seeded test account", exchange TEST-CHARM for credits, return to the Maw and spin.
5. Every bet, win, seed and exchange appears in the wallet ledger.

## Test-exchange boundaries

- Enabled only when `ARCADE_TEST_EXCHANGE=1`, **and** `DATABASE_URL` is unset, **and** `ARCADE_PRODUCTION` is not `1`. It refuses to run next to a database.
- In-memory only. No schema changes, no migration, nothing persisted. Old demo balances are not read or migrated.
- Every account opens at 0 credits and 0 TEST-CHARM. There is no top-up, grant, daily refill or reset route. "New account" creates another zero account.
- The seeded account exists only with `ARCADE_TEST_SEED=1` (`ARCADE_TEST_SEED_CHARM`, default 1000 TEST-CHARM, 0 credits). It is labelled and never assigned by default.
- Conversion is the owner-specified **1 CHARM = 1 Maw credit, in both directions** (`CREDITS_PER_CHARM = 1` in `server/arcade/maw/config.js`, no env override). The 1:1 rate implies no fee, spread or rounding: every whole amount converts exactly. The earlier provisional 10:1 rate is removed. Fees, if ever wanted, and production limits remain undecided, and the rate applies to real CHARM only after the activation gates below are met.
- Replay protection: every exchange and spin carries a request id; the same id with the same parameters returns the stored result, with different parameters it is rejected (409). Spins also check a state revision.
- The user can set their own daily limit; once the exchange is used that day, it cannot be raised until the next Toronto day.
- Credits and CHARM are presented as different things. CHARM can be redeemed for NFTs and is not assumed exempt from regulation.

## Enter The Maw provenance

Verified from the public client files only (see `server/arcade/maw/PROVENANCE.md`):

- `engine.js` is byte-identical to the public client engine (sha256 `8eddb5d5…3d6`), enforced by `npm run arcade`. It defines the 5x3 reels, five paylines, paytable, wild, portal scatter, Maw Overload, cascade ladder and the 4444x round cap.
- The client look, animation and sound code (`game.js`, `audio.js`, scoped `maw-original.css`) is reused. Edits: art paths, scoped CSS, archive storage key, an info dialog describing the test preview, removal of a contest sentence, and a funds notice.
- Art provenance: the owner states the original Enter the Maw project is theirs (Ugly Labs). The public site credits character art to Vince / Ugly Labs and says "No general-use asset licence is granted by this package". No other licence is claimed or invented here: the files in `public/assets/arcade/` and the audio script are committed as recovered from the owner's own site for use in this arcade, and are not offered for reuse by anyone else. Everything is served from this repository; there is no runtime request to the original ChatGPT-hosted site (checked by `npm run arcade`).

Not verified: the original server (`/api/spin`, `/api/session`, `/api/leaderboard`) was not accessible and no export was provided. The settlement wrapper in `server/arcade/test-ledger.js` is new. Bet ladder, Frenzy price (20x), free-spin counts and max bet in `server/arcade/maw/config.js` are the client's defaults, marked provisional; the original info text conflicts with them (max bet 10,000, 40x), so current live values are unknown. The leaderboard, contest rules and Discord login are not included.

## Discovery (read-only)

- Original Maw source or export: not found. Only the public static client files were reachable; the server was not.
- UglyBot CHARM architecture: the Railway Ugly Bot project (b9823dd4-e398-4aaa-b266-069ca9e604b1) and UglyBot 2.0 (ad106006-77cc-48e2-91a1-dbf51370d5f8) are not accessible from this agent. Its project list contains only The Gauntlet Online, so nothing about the existing CHARM identity or balance service was read, and no secret values were accessed.

## Release and rollback

- Before this release, production ran deployment 58dd6c39 (main, commit be1a9d6, "Protect branded translation terms"). To roll back: roll the TheGauntletOnline service back to that deployment in Railway, or revert the merge commit on main.
- No service, domain, variable or database setting changes are part of this release.

## Secure production integration (plan, not built)

1. Read-only discovery of the UglyBot CHARM identity and balance service (needs owner authorization; no secrets in this repo).
2. Server-authoritative, transactional ledger: balance moves in one DB transaction with idempotency keys, append-only entries, reconciliation job.
3. All game math and RNG on the server; client engine only animates. Independent audit of RTP.
4. Replay and race protection (request ids, revision checks, per-account locks), rate limiting, abuse monitoring.
5. User-set deposit and loss limits, cool-off and self-exclusion, enforced server-side.
6. Jurisdiction and age review before any real-value activation, treating CHARM as redeemable for NFTs.
7. Separate tables or schema for arcade data; no destructive migrations on existing tables.

## Unresolved dependencies

- Original Enter the Maw server source or export, and its live rules.
- Art and audio licence confirmation for use outside the original site.
- Production fees and limits (owner and compliance decision). The conversion rate is decided: 1 CHARM = 1 Maw credit both ways, with no fee implied; real exchange stays disabled until the gates in this document are met.
- UglyBot CHARM service access, API contract and auth.
- Legal and age review. Maw leaderboard and daily contest design.
- Real Discord identity sharing between the two games (not done; cross-game SSO was out of scope).
- Not tested: a real browser Discord login round trip, screen readers, Safari, and languages beyond a layout check on the InSquigniation lobby link (new `arcadeLobby` key added in en, fr, es).

## Tests

`npm run check`, `npm run smoke` (InSquigniation API regression), `npm run arcade` (zero opening balance, no top-up routes, seed flag, exchange boundaries, replay, limits, ledger conservation, engine hash, route and OAuth redirect checks).
