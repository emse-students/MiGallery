# Canari gallery notices

A member who opted in **on Canari's side** gets one push when new photos of them are found. MiGallery
has no notification channel of its own (owner, 2026-11-07): it tells Canari, counts only, and Canari
decides who is reached and how. This page is MiGallery's half (N2); Canari's receiver (N1) and the
tap route are in Canari's repository
([the entry](https://github.com/emse-students/canari/blob/main/docs/wiki/backlog.d/ecosystem-sign-in-handoff-sky-cercle-migallery.md)).
Decisions that hold: the notice is OFF by default, sent only to devices on Canari's content-free
push, and there is **no "announce this album" action, ever**.

Code: `src/lib/server/face-notices.ts`, tables in `src/lib/db/schema.sql`, the step in
`src/lib/db/notices-migration.ts`, the tick in `startFaceIngestWorker` (`face-ingest.ts`). Tests:
`tests/canari-notices.test.ts`.

## The definitions

- **`sub`** is the member's `users.id_user`: the value Canari's handoff token carries as `sub`, which
  the redemption looks up with `SELECT * FROM users WHERE id_user = ?`
  ([authentication](authentication.md#signed-in-from-canari-the-sign-in-handoff)). Nothing is mapped:
  a `sub` Canari does not know is Canari's to count and ignore.
- **Visible match**: a `face_matches` row of the member, not `rejected`, and either `auto` or
  confirmed by them (`VISIBLE_MATCH_SQL`, the ONE spelling of "a member's photo"
  ([photos-cv](photos-cv.md))).
- **To confirm**: `band = 'suggested' AND state = 'pending'` (`TO_CONFIRM_MATCH_SQL`), counted in
  FACES, the number of the badge. It rides along in the payload and **never opens a batch**.
- **New photo**: a visible match the member did not answer themselves (`decided_at IS NULL`: what
  they confirmed is not news to them), keyed by ASSET (the engine re-decides faces, so a face index
  is not stable), whose asset is not in `face_notice_ledger (user_id, asset_id)`. Two faces of one
  member in one photo count once.

## When a batch closes (durable state, never a clock)

Closing is PER MEMBER, on a **settled tick**: the ingestion pass was not stopped (no service down)
and not truncated (the slots of its 500-asset limit were not all filled by assets that could still
produce news: the queue was drained). `face_notice_open` keeps, per member, the new-photo count of
the previous tick. On a settled tick, member X closes when X's own count equals the stored one
(nothing new for X since the previous tick); members whose count moved stay open and the others
close in the same transaction, so one member's constant activity never starves the rest. `toConfirm`
is NOT in that comparison (human answers move it all day): it is stored for display and read fresh
inside the closing transaction. On an unsettled tick nothing closes, every open member's figures just
follow. A multi-tick import therefore gives ONE notice, one tick (10 minutes) after its last photo is
matched, and never one mid-import. The stored count also sees matches that did not come from the pass
(a re-match, an answer), which the pass result cannot.

**Stuck assets** (Immich has no preview yet: `last_error` starts with `no_preview:`, never counted
as an attempt) are selected LAST, in the slots the new assets leave, and do not count towards
"truncated". Otherwise a stuck queue of 500 or more would keep every tick unsettled and stop the
notices silently, and the least recently retried ones would crowd new assets out of the pass. They
are not news until they produce a match, and then they open a new batch. They stay visible in the
existing hourly ingestion report (`pendingCauses.no_preview`, an error once the oldest pending asset
is a day old); no second line is added.

Closing is ONE transaction: the ledger rows, the outbox rows and their recipients commit together,
so a crash neither announces twice nor loses a batch. Members closing at the same tick share outbox
rows of at most **200 recipients**, each row with its own batch id, so one refused body never parks
more than 200 members. A member whose photos were rejected between two ticks (count 0 at closing) is
left out.

## The outbox and the HTTP contract

`face_notice_outbox` (one row per closed batch; its `id` is the idempotency key) and
`face_notice_recipients` (counts only). The drain runs in the same ingestion tick (no new timer), whether or not the pass was settled:

```
POST $CANARI_NOTICES_URL
x-api-key: $MIGALLERY_NOTICE_KEY
content-type: application/json

{ "idempotencyKey": "<batch id, a uuid>",
  "kind": "gallery_new_photos",
  "recipients": [ { "sub": "<id_user>", "newPhotos": 3, "toConfirm": 1 } ] }   // 1 to 200 recipients
```

Never an asset, album or face id. Each request has the 4 s outbound budget.

| Answer                                | What happens                                                                                                                                                                                               |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2xx                                   | The batch is deleted (it names members: nothing is kept once delivered).                                                                                                                                   |
| transport failure, 5xx, 408, 409, 429 | Retried at the next tick with the SAME key; the drain stops at the first, Canari is down for the rows behind it too.                                                                                       |
| 401, 403, 404, 405                    | **Held**: a fact about the deployment (wrong key, route not live), the same for every batch. The drain stops, the row is KEPT, one error line per status. Parking would lose notices a fixed key delivers. |
| any other 4xx (400, 413, 415, 422...) | **Parked** (`parked_at`, `last_status`), logged at error, never retried: Canari refused THIS batch. Kept 30 days for the operator, then deleted; the hourly report logs an error while any is parked.      |

## Switching on

Everything is behind `CANARI_NOTICES_ENABLED` (`1` or `true`), plus `CANARI_NOTICES_URL` and the
secret `MIGALLERY_NOTICE_KEY` (Canari's `MIGALLERY_NOTICE_KEY`, same value). **OFF writes no ledger
row, no outbox row, and makes no request**; ON with the URL or the key missing is a deployment
mistake: logged once at error, nothing prepared.

**Every switch-on seeds the ledger** with the visible matches that exist then and drops the stale
open batches, in one transaction. `face_notice_state.enabled` is '1' after a tick that ran ON and
'0' after the first OFF tick that followed (the only write an OFF tick makes, and only on a database
that was ON once). So neither the history at the first switch-on nor the matches made while the
switch was off (on, off, on) are ever announced. A member who enrols after switch-on, or who gets
photos back after a withdrawal and a new enrolment or a bulk re-match, gets that backlog as ONE
count-only first notice: intended, the counts say what is new to the ledger.

**Left behind by an OFF.** Unsent outbox rows stay while the switch is OFF and are sent when it is
back ON, unless an erasure removed the recipient first; the hourly report names them at error. The
30-day retention of parked batches runs with the switch OFF too.

## Erasure (GDPR)

`eraseLocalFaceData` (withdrawal by the member or an admin, account deletion) calls
`eraseFaceNotices` inside the same transaction: the member's ledger rows, open batch and their entry
in any UNSENT outbox batch go; a batch left with no recipient is deleted unsent. The tables also
cascade with the account. A batch already accepted by Canari is not recalled (it held counts and an
id the member already owns). An erasure that commits while a send is in flight cannot recall that
body either: the window is at most the 4 s request budget. **Alumni merge** (`alumni-merge/merge.ts`): the ledger moves with the
face link (the moved photos are not announced to the target); the duplicate's open batch and unsent
entry are erased with its account.

## The report

Once per hourly ingestion report (never per tick): an error while a batch is parked, and an error
when an unsent batch is older than one hour or the drain is held, with the age of the oldest unsent
row, the maximum attempts, its last status and whether the drain is held (a held drain is persisted in `face_notice_state`, so a restart does not forget it). With the switch OFF it
reports only what is left over, and is silent when nothing is.

## Migration

`user_version` 8 -> 9 (`addNoticeTables`): purely additive, `schema.sql` creates five empty tables;
no pre-migration backup (like every additive step; no existing row is touched). The step asserts the
tables exist inside one transaction before moving the version; idempotent.

## Environment

`CANARI_NOTICES_ENABLED` (empty: OFF), `CANARI_NOTICES_URL` (`https://<canari>/api/external/gallery/notices`),
`MIGALLERY_NOTICE_KEY` (secret): `src/env.ts`, `.env.example`, `docker-compose.prod.yml` (passed
empty by default). The deploy workflow (`deploy.yml`, "Generate .env") reads the switch and the URL
from repository VARIABLES and the key from a repository SECRET: with the switch variable unset it
writes none of the three; set, it must read `1` or `true` (what the app reads as ON; `0` or
`false` is refused by name, never taken as off) and it requires the URL and the key, stopping the
deploy before writing anything otherwise. **Switching on is therefore three settings and a release**: the variables
`CANARI_NOTICES_ENABLED=1` and `CANARI_NOTICES_URL`, the secret `MIGALLERY_NOTICE_KEY`; switching off
is deleting the variable and releasing.
Owed before the switch: Canari's N1 live in production (merged 2026-12-20, Canari #5077, ships with
Canari 1.12.1), and Canari's C1 (its register, privacy policy and DPIA rows for the new recipient and the
ledger, in a Canari pull request). **MiGallery's side of C1 is done**: the `/cgu` page (sections 3, 4 and 5,
`cgu_s3_canari_*`, `cgu_s4_notices`, `cgu_s5_item_notices`, `cgu_s5_retention_notices`) says what is sent
(two counts per `sub`), the legitimate-interest basis, that Canari's notification rests on the member's consent in
Canari, the ledger and its erasure (withdrawal, account deletion), and the 30-day retention of parked batches;
`TERMS_VERSION` is 2026-12-21. A bump forces nobody to consent again: `recordFaceConsent` only stamps new `selfie`
rows (an open row on an older version is superseded only when that member consents again).
