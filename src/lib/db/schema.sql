-- Schéma de la base de données MiGallery

CREATE TABLE IF NOT EXISTS users (
    id_user TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    first_name TEXT,
    last_name TEXT,
    -- photos_asset_id: Immich asset id backing the chosen profile face. MiGallery
    -- generates its own square crop from it (see /api/faces), instead of Immich's
    -- tightly hard-coded person thumbnail. NULL = fall back to Immich's crop.
    photos_asset_id TEXT,
    -- role: 'admin' | 'mitviste' | 'user'
    role TEXT DEFAULT 'user',
    -- promo: e.g. 2024
    promo INTEGER,
    -- formation: e.g. 'InfoCom', 'DevOps', etc.
    formation TEXT,
    -- campus: 'saint-etienne' | 'gardanne', read from MiConnect's `campus` claim at every sign-in
    -- (NULL when the claim is absent: a campus is never guessed). See src/lib/campus.ts.
    campus TEXT,
    -- locale: preferred UI language ('fr' | 'en'). NULL = no explicit choice
    -- (falls back to the PARAGLIDE_LOCALE cookie, then the base locale).
    locale TEXT
);

-- No example users inserted by default. If you want to seed test users,
-- add them explicitly in your deployment scripts or a separate seed file.

-- Albums table: stores album metadata and visibility
-- Use Immich UUID as the canonical primary key (id)
CREATE TABLE IF NOT EXISTS albums (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    date TEXT,
    location TEXT,
    -- visibility: 'private' | 'authenticated' | 'unlisted'. A row that states none is private (the
    -- one default, DEFAULT_VISIBILITY in src/lib/albums.ts); the migration in
    -- src/lib/db/access-migration.ts wrote the old effective value into the rows made before.
    visibility TEXT NOT NULL DEFAULT 'private',
    -- visible: whether to show the album in public listings (1 = show, 0 = hide)
    visible INTEGER NOT NULL DEFAULT 1,
    -- cover_asset_id: the asset whose square thumbnail is this album's cover.
    -- Persisted so the gallery never has to ask the media backend "which asset
    -- is the cover?" on every page load, and so the on-disk cover file can be
    -- pruned when it stops being referenced. NULL = not resolved yet.
    cover_asset_id TEXT,
    -- cover_asset_type: 'IMAGE' | 'VIDEO', kept only to badge video covers.
    cover_asset_type TEXT,
    -- legacy_link_open: 1 while an unlisted album still answers to its bare album id as the link
    -- (the only link there was before share tokens). Cleared when the album is given a token, when
    -- it leaves `unlisted`. Added to older databases by ensureSchema (access-migration.ts).
    legacy_link_open INTEGER NOT NULL DEFAULT 0
);

-- Share links: the credential of an unlisted album. A link is the album page with `?k=<token>`;
-- the token is random, may expire, and is revoked or rotated from the album editor. Only the album
-- staff mint them. (docs/wiki/albums-and-permissions.md, "Share links")
CREATE TABLE IF NOT EXISTS album_share_tokens (
    id INTEGER PRIMARY KEY,
    album_id TEXT NOT NULL,
    -- sha256 (hex) of the token: the link itself is shown once, at creation or rotation
    token_hash TEXT NOT NULL UNIQUE,
    created_by TEXT,
    created_at INTEGER NOT NULL,
    expires_at INTEGER,
    revoked_at INTEGER,
    FOREIGN KEY(album_id) REFERENCES albums(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_album_share_tokens_album ON album_share_tokens(album_id);

-- Unified album permissions: the single source of truth for album access.
-- kind: 'user' | 'tag' | 'formation' | 'promo' | 'campus' (an opening to a whole campus). value holds the id/tag/formation/
-- promo (promo stored as TEXT). Historically backfilled once from four legacy
-- album_*_permissions tables (user/tag/formation/promo); those tables were dropped
-- by the database.ts migration at PRAGMA user_version 2 (WP-3a).
CREATE TABLE IF NOT EXISTS album_permissions (
    album_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (album_id, kind, value),
    FOREIGN KEY(album_id) REFERENCES albums(id) ON DELETE CASCADE
);

-- Associations (S3 of the multi-association refactor). MiGallery keeps its OWN roster: no link to
-- Canari is required. `id` is a stable slug. Nothing reads these tables for access yet; the album
-- rule still reads users.role (the switch is S5).
CREATE TABLE IF NOT EXISTS associations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    city TEXT,
    created_at INTEGER NOT NULL
);

-- Membership with fine-grained rights (0/1 each): upload, manage albums, publish beyond the
-- association, moderate, manage members, see all.
CREATE TABLE IF NOT EXISTS association_members (
    association_id TEXT NOT NULL,
    id_user TEXT NOT NULL,
    can_upload INTEGER NOT NULL DEFAULT 0,
    can_manage_albums INTEGER NOT NULL DEFAULT 0,
    can_publish_outside INTEGER NOT NULL DEFAULT 0,
    can_moderate INTEGER NOT NULL DEFAULT 0,
    can_manage_members INTEGER NOT NULL DEFAULT 0,
    can_see_all INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (association_id, id_user),
    FOREIGN KEY(association_id) REFERENCES associations(id) ON DELETE CASCADE,
    FOREIGN KEY(id_user) REFERENCES users(id_user) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_association_members_user ON association_members(id_user);

-- Which association owns an album (S4). A TABLE, not a column on albums, because the S7 co-ownership
-- needs several owners per album: the key (album_id, association_id) allows that, a column cannot.
-- Until S5 every album is owned by MiTV exactly once; nothing reads it for access yet.
CREATE TABLE IF NOT EXISTS album_owners (
    album_id TEXT NOT NULL,
    association_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (album_id, association_id),
    FOREIGN KEY(album_id) REFERENCES albums(id) ON DELETE CASCADE,
    FOREIGN KEY(association_id) REFERENCES associations(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_album_owners_association ON album_owners(association_id);

-- The DEFAULT AUDIENCE of an association: the formations its albums are usually shown to and a
-- ROLLING promo window (N back to N - promo_back, N = the newest promo on campus). A shortcut for the
-- album wizard and editor, never read by an access rule. `formations` is a JSON array of names. No
-- row = no default. Additive: an older server ignores the table.
CREATE TABLE IF NOT EXISTS association_audience_defaults (
    association_id TEXT PRIMARY KEY,
    formations TEXT NOT NULL DEFAULT '[]',
    promo_back INTEGER NOT NULL DEFAULT 3,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY(association_id) REFERENCES associations(id) ON DELETE CASCADE
);

-- Which association owns a photo that sits in NO album (S6c), captured when the photo is uploaded.
-- The ONE rule: no row means MiTV, so the photos uploaded before this table existed need no
-- backfill. No foreign key on purpose: an association removed later must not hand its photos to
-- MiTV (a cascade would be a row delete, i.e. "no row = MiTV"); a row naming a vanished association
-- is owned by nobody, so only the platform admin reaches it (fail closed).
CREATE TABLE IF NOT EXISTS asset_owners (
    asset_id TEXT PRIMARY KEY,
    association_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_asset_owners_association ON asset_owners(association_id);

-- Immich ids of the system albums (PhotoCV): durable, read per request instead of listing every
-- Immich album. A row is dropped when Immich answers 404 on it or the album under it was renamed.
CREATE TABLE IF NOT EXISTS system_albums (
    name TEXT PRIMARY KEY,
    id TEXT NOT NULL
);

-- User favorites: stores favorite photos per user (not shared with Immich)
CREATE TABLE IF NOT EXISTS user_favorites (
    user_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, asset_id),
    FOREIGN KEY(user_id) REFERENCES users(id_user) ON DELETE CASCADE
);

-- Photo access permissions: allows a user to grant specific people access to their "Mes photos" page
-- RGPD compliant: explicit consent to share biometric-linked photos with specific users only
CREATE TABLE IF NOT EXISTS photo_access_permissions (
    owner_id TEXT NOT NULL,           -- The user who grants access (owner of the photos)
    authorized_id TEXT NOT NULL,      -- The user who is granted access
    created_at TEXT DEFAULT (datetime('now')),
    PRIMARY KEY (owner_id, authorized_id),
    FOREIGN KEY(owner_id) REFERENCES users(id_user) ON DELETE CASCADE,
    FOREIGN KEY(authorized_id) REFERENCES users(id_user) ON DELETE CASCADE
);

-- Audit logs: events for admin review (creations, updates, deletions, logins)
CREATE TABLE IF NOT EXISTS logs (
    id INTEGER PRIMARY KEY,
    timestamp TEXT DEFAULT (datetime('now')),
    actor TEXT,
    event_type TEXT,
    target_type TEXT,
    target_id TEXT,
    details TEXT,
    ip TEXT
);
-- The 90-day purge and the admin log view both filter on the timestamp.
CREATE INDEX IF NOT EXISTS idx_logs_timestamp ON logs(timestamp);

-- Sessions: the server-side half of the login cookie. The cookie carries an
-- opaque token and NOTHING else, so a session is a row we own: it can be
-- expired, listed and deleted. Deleting the row IS logging out.
--
-- impersonated_id_user is the admin "act as" feature (see /admin/login-as). It
-- lives here rather than in a second cookie so it cannot outlive the session
-- that authorised it, and so the real account behind an impersonation is always
-- known - which is what makes stopping one safe to authorise.
CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    id_user TEXT NOT NULL,
    impersonated_id_user TEXT,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    -- 1 when the session was opened by a Canari sign-in handoff rather than by MiConnect. Such a
    -- session may browse and may NOT change anything until the user signs in through MiConnect
    -- in this browser (src/lib/server/step-up.ts). Added to older databases by ensureSchema.
    via_handoff INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY(id_user) REFERENCES users(id_user) ON DELETE CASCADE,
    FOREIGN KEY(impersonated_id_user) REFERENCES users(id_user) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_id_user ON sessions(id_user);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

-- The sign-in handoff's single-use ledger (docs/wiki/authentication.md, "Signed in from Canari").
-- `jti` is the primary key: the INSERT that adds a token's row IS the decision that it was not
-- used before. A row whose `exp` is more than the 30 s leeway in the past is deleted at each
-- redemption - its token is refused `expired` before it could reach the insert, so the row
-- protects nothing (a proof, not a timer).
CREATE TABLE IF NOT EXISTS handoff_redemptions (
    jti TEXT PRIMARY KEY,
    sub TEXT NOT NULL,
    exp INTEGER NOT NULL,
    redeemed_at INTEGER NOT NULL
);

-- API Keys: for external access (e.g. scripts, other apps)
CREATE TABLE IF NOT EXISTS api_keys (
    id INTEGER PRIMARY KEY,
    key_hash TEXT NOT NULL UNIQUE,
    label TEXT,
    scopes TEXT,
    revoked INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    -- owner_id: the admin who made the key (NULL = made before keys had an owner).
    owner_id TEXT,
    -- expires_at: epoch ms after which the key is refused (NULL = never).
    expires_at INTEGER,
    -- album_scope: NULL = unscoped (reads every album, the reach of every key made before scopes);
    -- 'open' = authenticated albums only; 'list' = the albums of api_key_albums; 'preview' = only
    -- GET /api/albums/[id]/preview. Added to older databases by ensureSchema.
    album_scope TEXT
);

-- The albums a 'list'-scoped key may read.
CREATE TABLE IF NOT EXISTS api_key_albums (
    key_id INTEGER NOT NULL,
    album_id TEXT NOT NULL,
    PRIMARY KEY (key_id, album_id),
    FOREIGN KEY(key_id) REFERENCES api_keys(id) ON DELETE CASCADE,
    FOREIGN KEY(album_id) REFERENCES albums(id) ON DELETE CASCADE
);

-- Avatar link revocations: a random salt per user whose signed avatar links were revoked
-- (src/lib/server/avatar-signature.ts). Keyed by id_user and deliberately NOT a foreign key: the
-- revocation must survive the deletion of the account, or a user recreated at their next sign-in
-- (same id_user) would re-validate every URL ever issued.
CREATE TABLE IF NOT EXISTS avatar_revocations (
    id_user TEXT PRIMARY KEY,
    salt TEXT NOT NULL,
    revoked_at INTEGER NOT NULL
);

-- Face crop erasures: a member's crop directory (data/cache/faces/members/<hash>) owed for
-- deletion. Written in the SAME transaction as the face data it follows (eraseLocalFaceData), and
-- deleted once the directory is gone (src/lib/server/face-erasure.ts, drainCropErasures), so a
-- crash between the COMMIT and the file deletion is finished by the next erasure pass. No foreign
-- key: the account it names is usually deleted in that very transaction. A row lives seconds; one
-- that outlives a day is logged at error.
CREATE TABLE IF NOT EXISTS face_crop_erasures (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL,
    requested_at INTEGER NOT NULL
);

-- Face consents: the record that a member agreed to link their face to their account, with when,
-- under which version of the terms (src/lib/legal.ts TERMS_VERSION) and HOW. source:
-- 'selfie' (the member linked a person from their own selfie), 'admin' (an admin linked it for
-- them) or 'legacy' (the link existed before this table: the consent was obtained by another
-- means, the owner keeps that proof, and created_at is the backfill date, NOT the consent date).
-- A withdrawal sets withdrawn_at and keeps the row; an account deletion takes it by cascade.
CREATE TABLE IF NOT EXISTS face_consents (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    version TEXT NOT NULL,
    source TEXT NOT NULL,
    withdrawn_at INTEGER,
    FOREIGN KEY(user_id) REFERENCES users(id_user) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_face_consents_user ON face_consents(user_id);

-- Face store, option C (docs/wiki/face-matching-option-c.md). Templates are BIOMETRIC, so every
-- vector is sealed (AES-256-GCM, src/lib/server/face-seal.ts) and bound by its authenticated
-- context: a reference to its member AND model (referenceContext), an embedding to its asset, face
-- index and model (embeddingContext) - a ciphertext copied elsewhere fails to open. A member's own
-- references are NOT told apart from one another. `secure_delete`
-- is ON (database.ts) so a deleted row is overwritten, not just unlinked.
--
-- face_references: up to 15 reference embeddings of a consenting member (source: 'selfie' |
-- 'photo' (a face they confirmed) | 'matched' (any face a faces v2 pass admitted, `auto`-proven or confirmed) | 'admin'
-- | 'seed', the last written only by the A7 seed). `asset_id`/`face_index` name the stored face a
-- reference was taken from (NULL for a selfie and for the A7 seed's), `taken_at` the capture date
-- of its photo (ms; the selfie's is its enrolment), which renewal reads. The trigger holds the cap
-- at FACE_MAX_REFERENCES (15) per member AND model whoever inserts (a test pins the number against
-- the constant; database.ts replaces an older trigger). An account deletion takes them by cascade.
CREATE TABLE IF NOT EXISTS face_references (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL,
    model TEXT NOT NULL,
    source TEXT NOT NULL,
    sealed BLOB NOT NULL,
    created_at INTEGER NOT NULL,
    asset_id TEXT,
    face_index INTEGER,
    taken_at INTEGER,
    FOREIGN KEY(user_id) REFERENCES users(id_user) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_face_references_user ON face_references(user_id);
CREATE TRIGGER IF NOT EXISTS trg_face_references_cap
BEFORE INSERT ON face_references
WHEN (SELECT COUNT(*) FROM face_references WHERE user_id = NEW.user_id AND model = NEW.model) >= 15
BEGIN
    SELECT RAISE(ABORT, 'face_references: at most 15 per member and model');
END;

-- face_negatives (faces v2, owner 2026-11-01): a face a member answered "not me" on, kept sealed
-- like a reference (its own context, so a negative never opens as a reference) for THAT member
-- only: a face nearer one of their negatives than to their nearest reference is not offered to
-- them. At most FACE_MAX_NEGATIVES (30) per member and model (the trigger; the code drops the most
-- redundant first). Withdrawal deletes them with the references; an account deletion by cascade.
CREATE TABLE IF NOT EXISTS face_negatives (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL,
    model TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    face_index INTEGER NOT NULL,
    sealed BLOB NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(user_id, model, asset_id, face_index),
    FOREIGN KEY(user_id) REFERENCES users(id_user) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_face_negatives_user ON face_negatives(user_id);
CREATE TRIGGER IF NOT EXISTS trg_face_negatives_cap
BEFORE INSERT ON face_negatives
WHEN (SELECT COUNT(*) FROM face_negatives WHERE user_id = NEW.user_id AND model = NEW.model) >= 30
BEGIN
    SELECT RAISE(ABORT, 'face_negatives: at most 30 per member and model');
END;

-- face_reference_selection (faces v2): which version of the reference selection last chose a
-- member's references (FACE_REFERENCE_SELECTION_VERSION). A member below it is re-selected once, in
-- the background (face-reference-upgrade.ts); the row is written in the same transaction as the
-- new references, so a crash resumes and a done member is never redone. Withdrawal deletes it.
CREATE TABLE IF NOT EXISTS face_reference_selection (
    user_id TEXT NOT NULL,
    model TEXT NOT NULL,
    version INTEGER NOT NULL,
    selected_at INTEGER NOT NULL,
    PRIMARY KEY(user_id, model),
    FOREIGN KEY(user_id) REFERENCES users(id_user) ON DELETE CASCADE
);

-- face_reference_ledger and face_match_ledger (faces v2.1): what a selection pass rewrote, kept so
-- it can be undone (src/lib/server/face-reference-ledger.ts, docs/wiki/face-matching-option-c.md).
-- Just BEFORE a pass replaces a member's references, their `face_references` rows are copied here
-- verbatim (the sealed blob is bound to the member and model, so a restore opens as it did) with
-- the selection `version` that rewrote them, and so are their PENDING matches (the faces waiting
-- or shown without a question). One snapshot per member and version. The sealed vectors are as
-- biometric as the references: withdrawal and an account deletion erase them with the rest
-- (`eraseFaceReferences`, cascade), and `purgeSelectionLedger` ends the undo window for everyone.
CREATE TABLE IF NOT EXISTS face_reference_ledger (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL,
    model TEXT NOT NULL,
    version INTEGER NOT NULL,
    saved_at INTEGER NOT NULL,
    source TEXT NOT NULL,
    sealed BLOB NOT NULL,
    created_at INTEGER NOT NULL,
    asset_id TEXT,
    face_index INTEGER,
    taken_at INTEGER,
    FOREIGN KEY(user_id) REFERENCES users(id_user) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_face_reference_ledger_user ON face_reference_ledger(user_id, version);
CREATE TABLE IF NOT EXISTS face_match_ledger (
    user_id TEXT NOT NULL,
    model TEXT NOT NULL,
    version INTEGER NOT NULL,
    saved_at INTEGER NOT NULL,
    asset_id TEXT NOT NULL,
    face_index INTEGER NOT NULL,
    distance REAL NOT NULL,
    runner_up REAL,
    band TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(user_id, model, version, asset_id, face_index),
    FOREIGN KEY(user_id) REFERENCES users(id_user) ON DELETE CASCADE
);

-- face_avatar_ledger (faces v2.1): the member's profile photo pointer just before a selection pass,
-- because the pass may set a DEFAULT profile photo from the faces it makes theirs, which other
-- members see. Restored by the undo only while the pointer is still a default (a choice is never
-- overwritten). One row per member and version.
CREATE TABLE IF NOT EXISTS face_avatar_ledger (
    user_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    saved_at INTEGER NOT NULL,
    photos_asset_id TEXT,
    photos_asset_source TEXT,
    PRIMARY KEY(user_id, version),
    FOREIGN KEY(user_id) REFERENCES users(id_user) ON DELETE CASCADE
);

-- face_rematch_pending (faces v2.1): a member whose references a selection pass rewrote and whose
-- re-match has not finished. Written in the SAME transaction as the references and the selection
-- marker, deleted when the re-match completes, so a crash in between is resumed by the next tick
-- instead of leaving the member marked done and stale.
CREATE TABLE IF NOT EXISTS face_rematch_pending (
    user_id TEXT NOT NULL,
    model TEXT NOT NULL,
    since INTEGER NOT NULL,
    PRIMARY KEY(user_id, model),
    FOREIGN KEY(user_id) REFERENCES users(id_user) ON DELETE CASCADE
);

-- face_embeddings (every detected face, non-members included) is NOT in this file: it lives in
-- data/faces.db (src/lib/db/face-database.ts), which no backup copies, because the faces are
-- recomputed from the photographs. Only what concerns consenting members stays here.
--
-- face_matches (lot A4): which member a stored face was given to, by
-- src/lib/server/face-engine.ts and nothing else. A face has at most ONE holder (a row not
-- 'rejected', the partial unique index); 'rejected' rows only remember who said "not me", so
-- the face is never offered to them again. `band` is the matcher's ('auto' shows without a
-- question, 'suggested' waits for the member), `state` the member's answer. The face itself
-- (asset_id, face_index, model) is a key of faces.db: no foreign key can cross the two files, so
-- face-engine.ts deletes the rows of a face it deletes. An account deletion takes them by cascade.
CREATE TABLE IF NOT EXISTS face_matches (
    asset_id TEXT NOT NULL,
    face_index INTEGER NOT NULL,
    model TEXT NOT NULL,
    user_id TEXT NOT NULL,
    distance REAL NOT NULL,
    runner_up REAL,
    band TEXT NOT NULL CHECK (band IN ('auto', 'suggested')),
    state TEXT NOT NULL CHECK (state IN ('pending', 'confirmed', 'rejected')),
    created_at INTEGER NOT NULL,
    decided_at INTEGER,
    PRIMARY KEY(asset_id, face_index, model, user_id),
    FOREIGN KEY(user_id) REFERENCES users(id_user) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_face_matches_holder
    ON face_matches(asset_id, face_index, model) WHERE state != 'rejected';
CREATE INDEX IF NOT EXISTS idx_face_matches_user ON face_matches(user_id, state, band);

-- Canari gallery notices (docs/wiki/canari-notices.md). ALL of it is empty while
-- CANARI_NOTICES_ENABLED is off. Every table naming a member is erased with the member's face data
-- (eraseLocalFaceData) and cascades with the account.
--
-- face_notice_ledger: the photos ALREADY announced to a member, keyed by asset (the engine
-- re-decides faces, so a face index is not stable). A batch = visible matches minus this.
CREATE TABLE IF NOT EXISTS face_notice_ledger (
    user_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    PRIMARY KEY(user_id, asset_id),
    FOREIGN KEY(user_id) REFERENCES users(id_user) ON DELETE CASCADE
);
-- face_notice_open: a member's batch that is open, with what the last tick saw of it. It closes at
-- the first tick that finds the same figures (nothing new arrived). Durable, never a clock.
CREATE TABLE IF NOT EXISTS face_notice_open (
    user_id TEXT PRIMARY KEY,
    new_photos INTEGER NOT NULL,
    to_confirm INTEGER NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id_user) ON DELETE CASCADE
);
-- face_notice_state: 'seeded_at' (epoch ms) = the ledger was seeded with the history at switch-on.
CREATE TABLE IF NOT EXISTS face_notice_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
-- face_notice_outbox: one row per CLOSED batch, written in the transaction that writes its ledger
-- rows. `id` is the batch id and the idempotency key of every send. Deleted on a 2xx; `parked_at`
-- set (with `last_status`) on a refusal that retrying cannot change.
CREATE TABLE IF NOT EXISTS face_notice_outbox (
    id TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_status INTEGER,
    last_error TEXT,
    parked_at INTEGER
);
-- face_notice_recipients: the entries of an outbox batch, counts only. A member's erasure deletes
-- theirs before the batch is sent.
CREATE TABLE IF NOT EXISTS face_notice_recipients (
    batch_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    new_photos INTEGER NOT NULL,
    to_confirm INTEGER NOT NULL,
    PRIMARY KEY(batch_id, user_id),
    FOREIGN KEY(batch_id) REFERENCES face_notice_outbox(id) ON DELETE CASCADE,
    FOREIGN KEY(user_id) REFERENCES users(id_user) ON DELETE CASCADE
);
