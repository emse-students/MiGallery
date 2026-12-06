const DAY_MS = 24 * 60 * 60 * 1000;

/** The longest an API key may be given to live: ten years. */
export const MAX_KEY_EXPIRY_DAYS = 3650;

/**
 * An expiry given as a number of days from now, as epoch milliseconds; null when none is given (the
 * key never expires); `invalid` for anything that is not a whole number of days in range.
 */
export function expiryOf(days: unknown, now: number = Date.now()): number | null | 'invalid' {
  if (days === undefined || days === null) {
    return null;
  }
  if (
    typeof days !== 'number' ||
    !Number.isInteger(days) ||
    days < 1 ||
    days > MAX_KEY_EXPIRY_DAYS
  ) {
    return 'invalid';
  }
  return now + days * DAY_MS;
}

/** An admin key may live this long at most (owner decision, 2026-12-06). */
export const ADMIN_MAX_EXPIRY_DAYS = 30;

/** A key that is not an admin key lives this long unless told otherwise. */
export const DEFAULT_EXPIRY_DAYS = 365;

export type ExpiryChoice = { expiresAt: number | null } | { error: string };

/**
 * The expiry a NEW key gets. `days` absent takes the default (30 days for an admin key, a year for
 * the others); an explicit `null` is "jamais", refused for an admin key; a number is checked
 * against {@link expiryOf} and, for an admin key, against {@link ADMIN_MAX_EXPIRY_DAYS}.
 */
export function expiryForNewKey(
  days: unknown,
  isAdmin: boolean,
  now: number = Date.now()
): ExpiryChoice {
  if (days === undefined) {
    return {
      expiresAt: expiryOf(isAdmin ? ADMIN_MAX_EXPIRY_DAYS : DEFAULT_EXPIRY_DAYS, now) as number,
    };
  }
  return checkedExpiry(days, isAdmin, now);
}

/**
 * The expiry of a RESCOPE: `days` absent keeps the stored one (`expiresAt: undefined`), `null`
 * clears it (refused for an admin key), a number sets it (an admin key: 30 days at most).
 */
export function expiryForRescope(
  days: unknown,
  isAdmin: boolean,
  now: number = Date.now()
): { expiresAt: number | null | undefined } | { error: string } {
  if (days === undefined) {
    return { expiresAt: undefined };
  }
  return checkedExpiry(days, isAdmin, now);
}

function checkedExpiry(days: unknown, isAdmin: boolean, now: number): ExpiryChoice {
  if (days === null) {
    return isAdmin
      ? { error: `An admin key must expire within ${ADMIN_MAX_EXPIRY_DAYS} days` }
      : { expiresAt: null };
  }
  const at = expiryOf(days, now);
  if (at === 'invalid') {
    return { error: 'expiresInDays is a whole number of days from 1 to 3650' };
  }
  if (isAdmin && typeof days === 'number' && days > ADMIN_MAX_EXPIRY_DAYS) {
    return { error: `An admin key must expire within ${ADMIN_MAX_EXPIRY_DAYS} days` };
  }
  return { expiresAt: at };
}

/** A free-text field of a key: trimmed, empty is null, and `invalid` past `max` characters. */
export function noteOf(value: unknown, max: number): string | null | undefined | 'invalid' {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    return 'invalid';
  }
  const text = value.trim();
  if (text.length > max) {
    return 'invalid';
  }
  return text === '' ? null : text;
}

/** The longest "utilisée par" and note a key keeps. */
export const KEY_USED_BY_MAX = 120;
export const KEY_NOTE_MAX = 300;
