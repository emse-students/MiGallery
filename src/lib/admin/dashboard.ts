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

export type MemoryStatus = 'ok' | 'watch' | 'high';

const GIB = 1024 ** 3;

/**
 * The one word the health card shows for the server's memory (the resident set, what the host
 * actually bills): under 1 GiB is fine, under 2 GiB is worth a look, above is high. The raw figures
 * stay in the collapsed technical details.
 */
export function memoryStatus(rssBytes: number): MemoryStatus {
  if (rssBytes < GIB) {
    return 'ok';
  }
  return rssBytes < 2 * GIB ? 'watch' : 'high';
}
