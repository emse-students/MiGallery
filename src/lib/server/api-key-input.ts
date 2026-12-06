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
