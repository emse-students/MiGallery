import { normaliseCampus, type Campus } from '#lib/campus.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('campus-claim');

/**
 * The campus a person's MiConnect profile names (`campus` claim, `profile` scope), or null. `claim`
 * is whatever the claim held: a string, or absent. An unknown value is logged and dropped - the
 * campus is never guessed, and a person with none gets nothing through a campus rule while keeping
 * every other access.
 */
export function campusFromClaim(claim: unknown): Campus | null {
  if (claim === undefined || claim === null || claim === '') {
    log.debug('campus claim absent');
    return null;
  }
  const campus = normaliseCampus(claim);
  if (!campus) {
    log.warn('campus claim is not a known campus, dropped', {
      kind: typeof claim,
      length: typeof claim === 'string' ? claim.length : null,
    });
  }
  return campus;
}
