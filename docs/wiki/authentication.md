# Authentication and authorization

MiGallery authenticates through **Authentik** (the shared MiConnect instance) via
OpenID Connect, and authorizes each API call with a scope model backed by either
the session or an API key.

## Login flow (OIDC)

The routes live under `src/routes/api/auth/`:

- **`GET /api/auth/login`** starts the OIDC flow (redirect to Authentik). It
  accepts `?redirectTo=<in-app path>`, which it parks in that flow's own cookie
  for the round trip (see below).
- **`GET /api/auth/callback`** handles the return: it resolves the Authentik
  identity to a local `users` row (matched by the OIDC `sub` stored as
  `id_user`), and sets the session cookie.
- **`GET /api/auth/logout`** clears the session.

### Coming back to the page that was asked for

A shared album link opened while logged out used to end on the home page: the
guard answered a bare `redirect(303, '/')` and the requested path was gone. It
now travels with the visitor, through three hops, all validated by
`safeRedirectTarget` (`src/lib/auth-redirect.ts`):

1. the guard bounces to `/?redirectTo=<path>` (`loginBounceTarget`);
2. the sign-in button forwards it to `/api/auth/login?redirectTo=<path>`
   (`loginUrlWithRedirect`), which parks it in the flow's cookie (below), with
   the flow's nonce. A flow without a destination parks none, and an abandoned
   flow's cookie is never read by another flow, so it cannot steer the next login;
3. the callback reads it, validates it **again** (the cookie is browser input
   like any other), deletes it, and redirects there instead of `/`.

### One cookie per sign-in flow (2026-12-05)

Each flow has its own cookie, `__oidc_flow_<state>` (`src/lib/auth-flow.ts`):
httpOnly, Secure, 10 minutes, `Path=/api/auth/callback`, so no other request
carries it. Its value is the flow's nonce and destination. The callback finds
the cookie NAMED by the `state` it receives (a value of the login's shape only),
and refuses with 400 when there is none; the cookie is deleted whatever the
outcome. Before, one `__oidc_state` cookie served every flow: a second sign-in
started before the first returned (two tabs, a double tap) overwrote the first
one's state, and the first callback ended on a bare "State validation failed"
page (R8 of [responsive-readings](responsive-readings.md)).
`tests/auth-routes.test.ts` runs two flows side by side against the built
server.

The nonce goes to the provider, travels in the flow cookie, and the callback
refuses (401) an ID token whose `nonce` claim is not that flow's
(`nonceMatches` in `src/lib/auth-flow.ts`, called by `completeOIDCFlow` before
any user row is touched; 2026-12-06). The state ties the callback to the
browser that started the flow, not the code: someone who starts a flow of their
own and pastes another person's stolen code into its callback passes the state
check, and only the nonce, carried inside that code's ID token, tells them
apart. A token without a nonce is refused as well: MiConnect (authentik) copies
the nonce of the authorization request into the ID token, so a missing one is
not an answer this flow can get - read on production with a real sign-in the
day it shipped.

Two rules the guards encode:

- **Only the anonymous case carries a destination.** A visitor who is logged in
  and simply not allowed (`explainAlbumAccess`, a non-admin under `/admin`) gets a
  plain `/`; giving them a destination would return them to the same refusal
  forever. `requireAdminPage` (`src/lib/server/auth.ts`) is that split for the
  admin pages, and the pages that guard on `parent()` split it inline.
- **A path starting with `/` is not proof it is ours.** `//evil.com` and
  `/\evil.com` both do, and both leave the site; so do control characters in a
  `Location` value, and `/api/auth/*` (a login loop). `tests/auth-redirect.test.ts`
  pins the whole refusal list.

An unlisted album is unaffected: it returns before any auth check, so a public
link never bounces at all.

Claims used: `sub` (the stable user id), name, `promo`, `formation`, `campus` (the `profile` scope,
`saint-etienne` or `gardanne`, stored in `users.campus`, NULL when absent: [governance](governance.md#campus-c1)). A user's
role is **not** taken from the SSO; it is stored locally (`users.role`) so it is
never escalated by a login.

**Nothing but the SSO writes `promo`.** A `FirstLoginModal` used to ask the user
for their own graduation year whenever the claim was missing, gated on a
`users.first_login` column. It was deleted, column included: Authentik describes
277 of the 280 accounts on prod, and for the school staff it does not describe,
the modal wrote NULL over NULL - its only effect was to stop showing itself. It
was also the one place a user could **choose** a promo, and a promo is an
album-access key (see [albums-and-permissions](albums-and-permissions.md)).

**The row is a copy, not a second opinion.** `handleUserInDatabase`
(`src/lib/auth.ts`) rewrites `first_name`, `last_name`, `promo`, `formation` and `campus`
on **every** login, **nulls included**. Until 2026-08-24 it skipped the absent
claims, so a _change_ in Authentik propagated but a _removal_ never did: a promo
the school had taken off an account kept opening that promo's albums, with
nothing in the product able to close it. Writing the null is sound only because
of where that runs - `completeOIDCFlow` reaches it after the token exchange
**and** the userinfo fetch have both succeeded, so a missing claim is the IdP's
answer, never an unreachable IdP; a transport failure returns earlier and
touches nothing. Every erasure is logged at WARN with the value it replaced.

`role`, `photos_asset_id` and `locale` are deliberately outside
that set - they are MiGallery's own, and are left out of the update payload so
the generated `SET` never names them. `tests/sso-mirror.test.ts` pins all four
behaviours against a throwaway SQLite file.

### The ID token is verified (2027-01-01)

Before the nonce is read, `verifyIdToken` (`src/lib/server/id-token.ts`) checks the token with
`jose`: signature against the JWKS named by the discovery document of `MICONNECT_ISSUER`
(`<issuer>/.well-known/openid-configuration`, whose `issuer` must be that one), `iss`, `aud` (the
client id), `exp`, and `RS256` only. Any failure, an unreachable provider included, logs an error
and answers the callback with 401: there is no unverified path. The userinfo answer must then name
the same `sub` as the verified token, or the sign-in is refused the same way. The key set is cached per process
and refetched when a token names an unknown key, so a key rotation needs no restart.
Tests: `tests/id-token.test.ts` (a local RSA key and a fake provider).

## Sessions

**One cookie, and it carries no identity.** `migallery_session` holds a random
opaque token; everything else is a row of the `sessions` table
(`src/lib/db/sessions.ts`), which the server owns:

| column                      | meaning                                                      |
| --------------------------- | ------------------------------------------------------------ |
| `token`                     | what the cookie carries, and the only thing it carries       |
| `id_user`                   | the account that authenticated                               |
| `impersonated_id_user`      | set while that account acts as someone else                  |
| `created_at` / `expires_at` | 7-day lifetime, the same as Sky and the Canari refresh token |

`resolveSession` returns both the **effective** user (the impersonated one when
impersonating) and the **real** one. `getCurrentUser` answers the first,
`getRealUser` the second, and only decisions _about_ an impersonation may use it
(`src/lib/server/auth.ts`). There is no fallback chain: a request either carries
a live session or it is anonymous.

Because the row is ours, a session is revocable: `deleteSession` is what logout
does, deleting a user takes their sessions with it through the foreign key, and
signing an account out everywhere is one `DELETE ... WHERE id_user = ?` away.

> **History.** Until 2026-08 the cookie held the RAW `id_user` and nothing
> verified it, while a second signed cookie (`current_user_id`, HMAC with
> `COOKIE_SECRET`) carried impersonation. Any logged-in user could therefore
> become any other by editing one cookie - the ids being handed out by
> `/api/albums/permissions/options`. Both cookies are now deleted on sight by
> `hooks.server.ts`, and `COOKIE_SECRET` no longer exists: an opaque token needs
> no key, so there is nothing left to leak or to rotate.

## Signed in from Canari (the sign-in handoff)

**Canari, already signed in, opens MiGallery signed in**, instead of MiGallery asking for a MiConnect
login the browser has long forgotten. Canari mints a 60-second ES256 token naming the user (`sub`),
this site (`aud: migallery`) and a page (`dest`), and opens `https://gallery.mitv.fr/auth/handoff#<token>`.
The design, the threats and the contract are Canari's
([design note](https://github.com/emse-students/canari/blob/main/docs/wiki/backlog.d/sign-in-handoff-to-the-ecosystem-sites-and-migallery-notifications.md),
section 8). Canari turns it on for MiGallery with a flag, only after this is live.

**The landing page** (`src/routes/auth/handoff/+page.svelte`) reads the token from the FRAGMENT,
which no browser sends to a server, removes it from the address bar at once, and posts it to the
redemption. It is served `Cache-Control: no-store`, `Referrer-Policy: no-referrer` and
`Content-Security-Policy: frame-ancestors 'none'`, so no other page can frame the interstitial
(`hooks.server.ts`). **The interstitial is ALWAYS shown** before a session opens - "Tu vas être
connecté en tant que B", with B's photo, or "Tu es connecté en tant que A. Continuer en tant que B ?" -
except when this browser is already signed in as B, when nothing changes hands. Annuler writes
nothing. The photo is the SIGNED avatar URL (`avatar-signature.ts`), since the browser usually has
no session yet: only the holder of a token naming B is shown it, and it shows B's own photo only.

**The redemption**, `POST /api/auth/handoff` (`src/lib/server/handoff/redeem.ts`), in this order,
every refusal logged `[HANDOFF] refused class=<outcome> jti=<jti or none>` and **never the token**:

1. `Origin` exactly this site's own, else `403 bad_origin` (the `/api/auth/` prefix skips the
   global CSRF hook, so the route checks it itself); JSON; a token of at most 4096 characters.
2. Steps 1-3 of the contract, the VENDORED verifier `src/lib/server/handoff/handoff-verify.ts`
   (byte-identical to Canari's `libs/handoff/handoff-verify.ts`, compared by Canari's
   `tools/ecosystem-shape/shape.mjs`): ES256 only, `typ`, the ONE issuer `CANARI_HANDOFF_ISSUER`,
   audience `migallery`, 30 s of leeway, a lifetime of at most 60 s, `dest` through
   `safeRedirectTarget` (or `/`). The keys come from `CANARI_HANDOFF_JWKS` through jose's
   `createRemoteJWKSet` with a 60 s cache. **Keys that cannot be fetched** (Canari unreachable, a
   timeout, a non-200) are `503 keys_unavailable`, logged at ERROR - an outage, never the token's
   fault; the verifier decides it inside the key resolver, so nothing a token carries can be
   classified as one.
3. No `confirm: true` -> the interstitial's data, **nothing written**: the click posts the same
   token again. A `sub` with no `users` row -> `unknown_user`, and the page goes through the ordinary
   MiConnect login with `redirectTo=dest` (an honest first visit).
4. **Single use from durable state**: `INSERT OR IGNORE INTO handoff_redemptions`, `jti` the
   primary key, in ONE transaction with step 6 (`inTransaction`), so the ledger row, the old
   session's deletion and the new session land together or not at all. No row inserted -> `409 replayed`, at warn. The rows whose `exp` is past the leeway
   are deleted first, by proof: step 2 refuses their tokens as `expired` before they reach here.
5. **Admission (F1)**: the EXISTING row, nothing written on it - the claims are not refreshed by a
   handoff; the next MiConnect sign-in does that.
6. **The ordinary session, MARKED**: one `sessions` row, 7 days, the `migallery_session` cookie,
   and `via_handoff = 1`. A session of another user in this browser is deleted first; the same
   user's is kept as it is.

**The step-up - what makes a forged handoff harmless** (`src/lib/server/step-up.ts`, `src/lib/step-up.ts`).
Anyone with a Canari account can mint a token for THEMSELVES and carry it to a victim's browser,
which would then browse as the attacker - and could, say, enrol their own face into the attacker's
account. So a marked session may BROWSE and may CHANGE NOTHING: `hooks.server.ts` refuses every
`POST`, `PUT`, `PATCH` and `DELETE` from it with `403 { code: "STEP_UP_REQUIRED" }` and the header
`x-step-up-required: 1`, before any handler runs - DEFAULT DENY, so a new route is guarded without
anyone remembering it. The exemptions are an explicit list, each with its reason (logout, the
redemption itself, the display language, the download token; NOT `change-user`, so starting an
impersonation needs the MiConnect sign-in too). The browser
(`hooks.client.ts`) sends a refused page through the ordinary MiConnect sign-in with the page as
its destination; the callback deletes the marked session and opens an unmarked one, so after one
MiConnect sign-in the user acts normally. `tests/step-up.test.ts` loads every route module in
`src/routes` and reads the handlers it really exports and fails on a route the guard lets through or an exemption that names no route.

**Configuration**: `CANARI_HANDOFF_ISSUER` and `CANARI_HANDOFF_JWKS`, defaults in
`docker-compose.prod.yml` (production Canari, `https://canari.emse.fr`). Unset, the redemption
answers `404 not_offered` and the page goes to the ordinary login.

**Tests**: `tests/handoff.test.ts` - every vector of Canari's `handoff-token.cases.json` (copied to
`tests/fixtures/`, regenerated only in Canari), the replay, a wrong `Origin`, the interstitial with
no session and with another user's, `unknown_user`, the marked session, the token in no log line;
`tests/step-up.test.ts` - the guard and the route enumeration.

## Roles

`users.role` is one of:

- **`admin`** - full access, including `/admin/*` and admin API scope.
- **`user`** - default. What an association member (MiTV staff) may do is NOT a role: it is the rights of
  their membership, set by the platform admin on `/admin/associations` or by the association's own
  manager on `/mon-association` ([governance](governance.md)). The former `mitviste` label was retired
  by the `user_version` 6 migration ([governance](governance.md#s5b-the-label-is-retired)); a stored
  value this gallery does not define reads as `user`.

Role is local and authoritative; the SSO cannot change it.

## Scopes and the permission helpers

`src/lib/server/permissions.ts` centralizes authorization. Every protected API
handler calls one of:

- **`requireScope(event, scope, opts?)`** - the main gate. `scope` is one of
  `public | read | write | admin`. It accepts EITHER a session OR an `x-api-key`
  header:
  - `public` returns immediately (no auth).
  - With an API key: the raw key is verified against the requested scope
    (`verifyRawKeyWithScope`), with the natural hierarchy `admin > write > read`.
    Non-GET or admin-scope key usage is logged.
  - With a session: `getCurrentUser` must resolve a user (else 401); `admin`
    additionally requires `ensureAdmin` (else 403). `allowSelf` + `targetUserId`
    lets a user act on their own resource at `write` level without being admin.
  - Returns `{ user, grantedScope, viaApiKey }`.
- **`requireSession(event)`** - session only (no API key), returns the `UserRow`.
- **`requireAdminSession(event)`** - admin session only.

## API keys

For external/server-to-server access (`/api/external/*`, scripts, other apps).
Keys are stored **hashed** in the `api_keys` table (`key_hash`, `label`,
`scopes`, `revoked`, `created_at`, `owner_id`, `expires_at`, `album_scope`) and managed under
`/admin/api-keys`. A key carries one or more scopes; an `admin`-scoped key can reach every admin
endpoint. Presented via the `x-api-key` (or `X-API-KEY`) header. Usage is audit-logged.

**What a key reads of the albums (2026-12).** A key used to read every album whatever its scope.
Each key now has:

- an **owner** (`owner_id`): the admin who made it, taken from the session, never from the body;
- an **expiry** (`expires_at`, set in days at creation or rescope): an expired key is refused (403,
  logged at warn);
- an **album scope** (`album_scope`):
  - none (NULL, "unscoped"): reads every album - the reach of every key made before scopes. Each such
    key shows in the admin list as "Unrestricted, no owner" so an admin can rescope it;
  - `open`: the albums whose visibility is `authenticated`, and no other (an unlisted album needs its
    link, which a key does not hold);
  - `list`: exactly the albums named in `api_key_albums`, whatever their visibility;
  - `preview`: the preview card (`GET /api/albums/[id]/preview`: name, date, place, visibility) of any
    album and nothing else - no photo, no photo list, no album list. **This is the scope of Canari's
    link-preview key**, which reads that route only.
  - `avatars`: a member's profile photo (`GET /api/users/[id]/avatar`) and nothing else - no album, no
    preview card, no photo. It exists so Canari can show MiGallery avatars with a key that reaches
    nothing more. The avatar route is the ONLY one that lets an `avatars` key through (`allowScopedKey`
    plus `keyMayReadAvatar`: unscoped or `avatars`); every other route refuses it by default, the
    album list and the photo reads with an explicit 403 (never an empty 200), and a `preview`, `open`
    or `list` key is refused on the avatar. `GET /api/users/avatar-presence` (which Canari's core-service asks with the same key as the avatars) is the second avatar route and passes the same gate (`requireAvatarRead`). `tests/api-key-avatars-scope.test.ts` pins both directions and WALKS every route under `src/routes/api`: an `avatars` key is refused everywhere except the two avatar routes and the album routes that judge it themselves, so a new route cannot be added unguarded.

**Lesson (2026-12-06): a key serves what it serves.** Canari's one key served TWO purposes, link
previews AND avatars. Narrowing it to `preview` cut Canari's avatars for about 18 minutes. Before
narrowing a key, find everything that uses it; the admin list says what each key is for, and the
rescope form warns that narrowing a key breaks whatever else uses it. The way out for a two-purpose
consumer is two keys, one per purpose (`preview` and `avatars`), never a wider key.

A scoped key holds the `read` scope only (`write` or `admin` next to an album scope is refused at
creation and rescope). The scope narrows reads and is **default deny**: `requireScope` refuses a
scoped key on every route unless the route passes `allowScopedKey` and judges the album itself (the
album routes, the photo reads through `requireAssetRead`, `GET /api/albums`, `GET
/api/external/media/[id]`, and the photo reads of the Immich proxy); a route added later is closed to it
without anyone remembering. Rescoping is `PATCH /api/admin/api-keys/[id]` (admin) and the "Change reach"
button of the admin list; both write an audit row. `tests/api-key-scope.test.ts` pins it.

**Key safety (slice A of the admin rework, 2026-12-06).** `tests/api-key-safety.test.ts` pins:

- a rescope WITHOUT `expiresInDays` keeps the stored expiry (it used to clear it silently, so a
  rescope made a bounded key immortal); only an explicit `expiresInDays: null` ("Sans date de fin")
  clears it;
- `DELETE /api/admin/api-keys/[id]` writes a `delete` / `api_key` journal row (label, scopes, reach,
  expiry, owner - never a secret, which is stored only hashed); an unknown id is a 404;
- the admin list hides revoked keys and returns `owner_name` in words (the account's name, "script,
  sans propriétaire", "clé n°N" for a key made by a key, "compte supprimé");
- `scripts/create-api-key.cjs [label] [scopes] [--expires-days N|never]`: an `admin` key made by
  script expires in 1 day unless told otherwise.

**A key's last use (slice B of the admin rework, 2026-12-06).** `api_keys.last_used_at` (epoch ms) and
`last_used_kind` are written in `requireScope`'s key branch, AFTER the key was accepted. That
holds for refusals INSIDE `requireScope` (unknown, expired, lacking the scope, a scoped key on a
route that does not apply its scope); a route that accepts the key and then refuses it by its own
rule (an album outside the key's scope, say) has already recorded the use: the use records that the
key was PRESENTED and valid, not that the route served it. The kind is the album scope when the key has one (`preview`, `open`, `list`),
else the scope the route asked for (`read`, `write`, `admin`). The write is throttled to once an hour
**from durable state**: the hot path reads `last_used_at` with the key (`resolveApiKey`) and asks
`keyUseIsDue` (never recorded, or an hour old) BEFORE writing, so a request inside the hour writes
nothing; `recordKeyUse` is then one `UPDATE ... WHERE last_used_at IS NULL OR last_used_at <= now - 1h`,
so it holds across restarts and processes and no in-memory timer exists (a call inside the hour writes
nothing, so the kind shown is the one of the first call of the hour). The admin list returns both.
The `api_usage` journal row now targets the key's **id** (it used to hold the first 8 characters of
the secret) and is written for every mutating call (HEAD counts as GET) and every admin call; the old rows that
held a prefix are redacted (`redacted`) once by `upgradeAlbumAccess`, and the activity feed never shows one. `tests/api-key-last-use.test.ts` pins it.

**The keys page (slice D of the admin rework, 2026-12-06).** `/admin/api-keys` shows each key as a
summary card (the GOV.UK summary-card pattern), never a table: what it is **for** (`describeKey`, a
pure function in `src/lib/api-key-describe.ts`, one plain sentence per reach), who **uses** it
(`api_keys.used_by`), where its secret is **stored** (`api_keys.note`), who made it, when it ends, and
its last use with the kind of reach. Keys with something to look at (never expires, expired or about
to, never used for a month, unused for 90 days, reads every private album, writes, unknown user)
come first, in "A vérifier", each with its reason. Creation starts from a purpose
(`src/lib/api-key-presets.ts`: profile photos, link previews, open albums, a list of albums, the
whole gallery, administration), then name, used by, note, expiry; the secret appears once in a
panel with ShareLinkPanel's wording ("Copiez ... maintenant : il ne sera plus affiché"). The rescope
form warns that **narrowing a key breaks whatever else uses it** (the 2026-12-06 lesson above).

Expiry rules (`src/lib/server/api-key-input.ts`): a new key with no `expiresInDays` expires in a
year, an admin key in 30 days; an **admin key must expire within 30 days at most and never takes
"jamais"**; other keys may take an explicit `expiresInDays: null` ("Jamais", shown with a warning).
A rescope without days keeps the date. `PATCH` without `albumScope` keeps the reach (an expiry or
notes edit alone). `usedBy` (120 characters) and `note` (300) are free text, kept when absent.
`scopes` is an allowlist of the exact names `read`, `write`, `admin` (anything else, `"admin "` or
`"read,admin"` included, is a 400), and the admin cap and `scopeRefusal` read the PARSED list. Any
PATCH of an admin key whose expiry is empty or further than 30 days is CLAMPED to 30 days from now,
so no edit leaves one unbounded; `create-api-key.cjs` refuses `never` and more than 30 days for an
admin key. A rescope writes the reach, the expiry and both notes in one transaction.
`tests/admin-api-keys-cards.test.ts` pins all of it.

## Impersonation

Admins can act as another user. `/admin/login-as?u=<id>` is a confirmation page that READS only;
its button sends `POST /api/change-user`, the one write (`tests/impersonation.test.ts`). That
route is stricter than the global Origin check (docs/wiki/architecture.md), and refuses with 403,
before reading the body:

- any request carrying `x-api-key`, whatever else it carries: impersonation exists only on a
  session, and a key's scope never stands in for the session's account;
- an `Origin` that is not EXACTLY this site's own (`url.origin`) - a MISSING `Origin` is
  refused, and the partner origins the global check admits are refused too;
- a `Content-Type` that is not `application/json`.

A start is then authorised on the session's REAL account being an admin (not on a scope, not on
the effective user), and refused with 409 while an impersonation already runs: a switch goes
through a stop. **Decision (2026-11-25, security review of the POST change):** the 409 is kept.
Before it, a switch was allowed whenever the impersonated account was itself an admin, so the
authorisation of the second start rested on the account being acted as; now every start is judged
on the admin's own account. Reversible: dropping the `session.impersonating` refusal in
`src/routes/api/change-user/+server.ts` restores the switch. The step-up applies as to any change. Stopping is the same POST with `userId: null`,
sent by the banner the root layout shows on every page while `session.impersonating` (the old
`GET /admin/stop-impersonating` is gone). A GET never starts or stops an impersonation: any link
only shows a page. A handoff session that impersonates is never trapped: its stop asks for the
MiConnect sign-in, whose callback replaces the session with one impersonating nobody, and logout
stays exempt from the step-up. It writes `impersonated_id_user` **on the caller's own session row**, so:

- the whole app behaves as that user, admin rights included - `ensureAdmin`
  judges the effective user, so impersonating a non-admin genuinely drops them;
- stopping is authorised on the session's REAL user
  (`canStopImpersonating`), which the client cannot influence - the previous
  design had to guess this from a second signed cookie;
- an impersonation cannot outlive the session that authorised it, so logging out
  ends it;
- nor the real account's admin role: `resolveSession` clears the column (at warn) on the first
  request after a demotion, and the session falls back to the real account; and
- the audit log (`logEvent`) records the REAL account, because that is who acted.

**Every start and stop is audited** (2026-12): `impersonation_start` and `impersonation_stop` rows in
`logs`, `actor` the real admin, `target_id` the account acted as, and the caller's address (`ip`);
the stop row is written before the session forgets who was impersonated. A refused start writes none.
The start row is written BEFORE the session changes, and a start whose row cannot be written is refused
(500): `impersonation_*` are mandatory audit rows (`AUTHORISING_EVENTS`; a failed write is logged at
error, and `logEvent` returns false). **Every end is audited, not only the button**: a logout while
impersonating, the purge of an expired session, and the clearing by `resolveSession` (target gone,
actor no longer admin) each write an `impersonation_stop` row whose `details.reason` says which
(`logout`, `session_expired`, `target_gone`, `actor_demoted`, `session_ended`, `stopped`).
`tests/change-user-audit.test.ts` pins it.
