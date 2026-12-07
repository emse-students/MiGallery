/**
 * The attention lines of the admin dashboard: one line per thing that needs a look, each linking to
 * its page. Pure so a test pins the wording choice (zero = reassuring, unknown = neutral).
 */
export type AttentionTone = 'ok' | 'warn' | 'neutral';

/** How a counted line reads: nothing to do is calm, something to do is a warning, unknown is neutral. */
export function toneForCount(count: number | null): AttentionTone {
  if (count === null) {
    return 'neutral';
  }
  return count > 0 ? 'warn' : 'ok';
}

/** Human uptime as whole days, hours and minutes (the largest two non-zero units). */
export function splitUptime(seconds: number): { days: number; hours: number; minutes: number } {
  const total = Math.max(0, Math.floor(seconds));
  return {
    days: Math.floor(total / 86400),
    hours: Math.floor((total % 86400) / 3600),
    minutes: Math.floor((total % 3600) / 60),
  };
}
