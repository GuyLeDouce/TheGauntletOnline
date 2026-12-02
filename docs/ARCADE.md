# UGLY ARCADE (preview branch)

Home of the Squigs Online Games. Draft work on `agent/ui-overhaul`. Nothing here is deployed to production, and nothing touches UglyDex or the original Enter the Maw site.

## Routes

| Route | What |
| --- | --- |
| `/` | Arcade lobby (two game cards, shared header, account context) |
| `/games/insquigniation/` | The existing Gauntlet game, unchanged behaviour. `/games/insquigniation` redirects (301) to the slash form |
| `/games/enter-the-maw/` | Enter The Maw, **test preview** on a fake ledger |
| `/wallet/` | Test-only wallet and mock exchange |
| `/?discord=...` | 302 to `/games/insquigniation/?discord=...` so existing Discord OAuth callbacks keep working. The OAuth redirect URI and `/api/*` contracts are untouched |
| `/api/test-arcade/*` | Test ledger API (404 unless enabled) |

Unknown `/games/<slug>/` returns 404. Adding a game is one slug in `ARCADE_GAME_SLUGS` in `server.js`, a folder in `public/games/`, and a card in the lobby.

## Demo flow

1. Start with `ARCADE_TEST_EXCHANGE=1 ARCADE_TEST_SEED=1 ARCADE_TEST_RATE_CREDITS_PER_CHARM=10 node server.js`.
2. Open the lobby. The header shows 0 arcade credits and 0 TEST-CHARM.
3. Open Enter The Maw: Spin is blocked and a notice points to the wallet.
4. In `/wallet/` choose "Use the seeded test account", exchange TEST-CHARM for credits, return to the Maw and spin.
5. Every bet, win, seed and exchange appears in the wallet ledger.

## Test-exchange boundaries

- Enabled only when `ARCADE_TEST_EXCHANGE=1`, **and** `DATABASE_URL` is unset, **and** `ARCADE_PRODUCTION` is not `1`. It refuses to run next to a database.
- In-memory only. No schema changes, no migration, nothing persisted. Old demo balances are not read or migrated.
- Every account opens at 0 credits and 0 TEST-CHARM. There is no top-up, grant, daily refill or reset route. "New account" creates another zero account.
- The seeded account exists only with `ARCADE_TEST_SEED=1` (`ARCADE_TEST_SEED_CHARM`, default 1000 TEST-CHARM, 0 credits). It is labelled and never assigned by default.
- Conversion uses `ARCADE_TEST_RATE_CREDITS_PER_CHARM`. Unset means conversion is disabled. The value 10 used in the preview is **provisional, test only**. No fee, production rate or production limit is chosen here.
- Replay protection: every exchange and spin carries a request id; the same id with the same parameters returns the stored result, with different parameters it is rejected (409). Spins also check a state revision.
- The user can set their own daily limit; once the exchange is used that day, it cannot be raised until the next Toronto day.
- Credits and CHARM are presented as different things. CHARM can be redeemed for NFTs and is not assumed exempt from regulation.

## Enter The Maw provenance

Verified from the public client files only (see `server/arcade/maw/PROVENANCE.md`):

- `engine.js` is byte-identical to the public client engine (sha256 `8eddb5d5…3d6`), enforced by `npm run arcade`. It defines the 5x3 reels, five paylines, paytable, wild, portal scatter, Maw Overload, cascade ladder and the 4444x round cap.
- The client look, animation and sound code (`game.js`, `audio.js`, scoped `maw-original.css`) is reused. Edits: art paths, scoped CSS, archive storage key, an info dialog describing the test preview, removal of a contest sentence, and a funds notice.
- Art is from the public site. Credits there state character art by Vince / Ugly Labs and "No general-use asset licence is granted by this package". Confirm usage with the owner.

Not verified: the original server (`/api/spin`, `/api/session`, `/api/leaderboard`) was not accessible and no export was provided. The settlement wrapper in `server/arcade/test-ledger.js` is new. Bet ladder, Frenzy price (20x), free-spin counts and max bet in `server/arcade/maw/config.js` are the client's defaults, marked provisional; the original info text conflicts with them (max bet 10,000, 40x), so current live values are unknown. The leaderboard, contest rules and Discord login are not included.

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
- Production conversion rate, fees and limits (owner and compliance decision).
- UglyBot CHARM service access, API contract and auth.
- Legal and age review. Maw leaderboard and daily contest design.
- Real Discord identity sharing between the two games (not done; cross-game SSO was out of scope).
- Not tested: a real browser Discord login round trip, screen readers, Safari, and languages beyond a layout check on the InSquigniation lobby link (new `arcadeLobby` key added in en, fr, es).

## Tests

`npm run check`, `npm run smoke` (InSquigniation API regression), `npm run arcade` (zero opening balance, no top-up routes, seed flag, exchange boundaries, replay, limits, ledger conservation, engine hash, route and OAuth redirect checks).
