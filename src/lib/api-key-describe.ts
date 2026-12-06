import { m } from '#lib/paraglide/messages.js';

/** The facts of one key the admin list returns (the subset {@link describeKey} reads). */
export interface KeyFacts {
  scopes: string | null;
  album_scope: 'open' | 'list' | 'preview' | 'avatars' | null;
  album_ids: string[];
  created_at: number;
  expires_at: number | null;
  last_used_at: number | null;
  last_used_kind: string | null;
  used_by: string | null;
  note: string | null;
}

/** How a key reads at a glance; drives the colour of the card, never its authority. */
export type KeyTone = 'ok' | 'warn' | 'danger';

export interface KeyDescription {
  /** What the key lets its holder do, in plain words (one sentence, no jargon). */
  purpose: string;
  /** How much the key can do: an admin key and a read-everything key are not a narrow one. */
  tone: KeyTone;
  expiry: { text: string; tone: KeyTone };
  lastUse: { text: string; tone: KeyTone };
  /** Why the key is in the "A verifier" section, one plain sentence each; empty when it is not. */
  review: string[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** A key unused for this long is worth a look: it may be dead weight. */
export const STALE_AFTER_DAYS = 90;
/** An unexpiring or soon-expiring key is flagged this many days ahead. */
export const EXPIRES_SOON_DAYS = 14;

const scopeList = (scopes: string | null): string[] =>
  (scopes ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

/** The words for a kind of reach recorded at a key's last use. */
function kindText(kind: string | null, locale: string): string {
  const o = { locale } as never;
  switch (kind) {
    case 'preview':
      return m.apikd_kind_preview({}, o);
    case 'avatars':
      return m.apikd_kind_avatars({}, o);
    case 'open':
    case 'list':
    case 'read':
      return m.apikd_kind_read({}, o);
    case 'write':
      return m.apikd_kind_write({}, o);
    case 'admin':
      return m.apikd_kind_admin({}, o);
    default:
      return m.apikd_kind_other({}, o);
  }
}

/**
 * Reads a key into plain words for the admin: what it is for, when it ends, when it was last used,
 * and what deserves a second look. Pure: the time is passed in. The locale is passed through to
 * every message so a test (or a script) is not bound to the page's language.
 */
export function describeKey(key: KeyFacts, now: number, locale = 'fr'): KeyDescription {
  const o = { locale } as never;
  const scopes = scopeList(key.scopes);
  const isAdmin = scopes.includes('admin');
  const canWrite = scopes.includes('write');

  let purpose: string;
  let tone: KeyTone = 'ok';
  if (isAdmin) {
    purpose = m.apikd_purpose_admin({}, o);
    tone = 'danger';
  } else if (key.album_scope === 'avatars') {
    purpose = m.apikd_purpose_avatars({}, o);
  } else if (key.album_scope === 'preview') {
    purpose = m.apikd_purpose_preview({}, o);
  } else if (key.album_scope === 'open') {
    purpose = m.apikd_purpose_open({}, o);
  } else if (key.album_scope === 'list') {
    purpose = m.apikd_purpose_list({ count: key.album_ids.length }, o);
  } else if (canWrite) {
    purpose = m.apikd_purpose_write({}, o);
    tone = 'danger';
  } else if (scopes.includes('read')) {
    purpose = m.apikd_purpose_read_all({}, o);
    tone = 'warn';
  } else {
    purpose = m.apikd_purpose_none({}, o);
  }

  const date = (at: number) => new Date(at).toLocaleDateString(locale);
  const review: string[] = [];

  let expiry: KeyDescription['expiry'];
  if (key.expires_at === null) {
    expiry = { text: m.apikd_expiry_never({}, o), tone: 'warn' };
    review.push(m.apikd_review_never_expires({}, o));
  } else if (key.expires_at <= now) {
    expiry = { text: m.apikd_expiry_ended({ date: date(key.expires_at) }, o), tone: 'danger' };
    review.push(m.apikd_review_expired({}, o));
  } else if (key.expires_at - now <= EXPIRES_SOON_DAYS * DAY_MS) {
    expiry = { text: m.apikd_expiry_on({ date: date(key.expires_at) }, o), tone: 'warn' };
    review.push(m.apikd_review_expires_soon({ date: date(key.expires_at) }, o));
  } else {
    expiry = { text: m.apikd_expiry_on({ date: date(key.expires_at) }, o), tone: 'ok' };
  }

  let lastUse: KeyDescription['lastUse'];
  if (key.last_used_at === null) {
    lastUse = { text: m.apikd_use_never({}, o), tone: 'warn' };
    if (now - key.created_at > 30 * DAY_MS) {
      review.push(m.apikd_review_never_used({}, o));
    }
  } else {
    const days = Math.floor((now - key.last_used_at) / DAY_MS);
    lastUse = {
      text: m.apikd_use_at(
        { date: date(key.last_used_at), kind: kindText(key.last_used_kind, locale) },
        o
      ),
      tone: days >= STALE_AFTER_DAYS ? 'warn' : 'ok',
    };
    if (days >= STALE_AFTER_DAYS) {
      review.push(m.apikd_review_stale({ days }, o));
    }
  }

  if (tone === 'warn' && !isAdmin && key.album_scope === null && scopes.includes('read')) {
    review.push(m.apikd_review_reads_everything({}, o));
  }
  if (tone === 'danger' && canWrite && !isAdmin) {
    review.push(m.apikd_review_writes({}, o));
  }
  if (!key.used_by) {
    review.push(m.apikd_review_unknown_user({}, o));
  }

  return { purpose, tone, expiry, lastUse, review };
}
