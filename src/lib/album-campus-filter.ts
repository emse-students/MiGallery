import { CAMPUSES, isCampus, type Campus } from '#lib/campus.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('album-campus-filter');

/**
 * The distinct campuses the LISTED albums carry (their labels), in the pickers' order. The campus
 * chips appear only when this spans two or more: a viewer whose list is all one campus sees
 * exactly what they saw before.
 */
export function campusesOwning(labelled: readonly (readonly Campus[])[]): Campus[] {
  const seen = new Set<Campus>();
  for (const list of labelled) {
    for (const campus of list) {
      seen.add(campus);
    }
  }
  return CAMPUSES.filter((c) => seen.has(c));
}

/**
 * The campus filter of the address (`?campus=<id>`): the id when it names one of `available`, null
 * otherwise. The filter exists only with two or more campuses in the list; an unknown value is
 * logged and ignored (never an error page), like the association filter.
 */
export function parseCampusFilter(
  raw: string | null | undefined,
  available: readonly Campus[]
): Campus | null {
  if (!raw || available.length < 2) {
    return null;
  }
  if (isCampus(raw) && available.includes(raw)) {
    return raw;
  }
  log.warn('album list: unknown campus filter ignored', { raw });
  return null;
}
