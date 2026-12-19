import type { DatabaseInstance } from '#lib/db/database.ts';
import { PERSON_SEARCH_LIMIT, PERSON_SEARCH_MIN, type PersonOption } from '#lib/person-search.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('people-search');

/** The most results a caller may ask for: the picker shows 8, nothing needs a directory. */
export const PEOPLE_SEARCH_MAX_LIMIT = 20;
/** The most ids a caller may exclude in one request (the URL stays short). */
export const PEOPLE_SEARCH_MAX_EXCLUDE = 200;

/** A parsed search request. */
export interface PeopleSearch {
  q: string;
  exclude: string[];
  /** Hide the members of this association (the "add a member" pickers). */
  notInAssociation: string | null;
  limit: number;
}

/** Read `q`, `exclude` (comma-separated ids), `notInAssociation` and `limit` from a query string. */
export function parsePeopleSearch(params: URLSearchParams): PeopleSearch {
  const exclude = (params.get('exclude') ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
    .slice(0, PEOPLE_SEARCH_MAX_EXCLUDE);
  const asked = Number(params.get('limit'));
  const limit =
    Number.isInteger(asked) && asked >= 1
      ? Math.min(asked, PEOPLE_SEARCH_MAX_LIMIT)
      : PERSON_SEARCH_LIMIT;
  return {
    q: (params.get('q') ?? '').trim(),
    exclude,
    notInAssociation: params.get('notInAssociation')?.trim() || null,
    limit,
  };
}

/**
 * Accounts whose name matches `q`, for a person picker. Every word of the query must appear in the
 * name, first name or last name (so "jean dup" finds "Jean Dupont"); `LIKE` wildcards in the query
 * are escaped. Returns ONLY what the picker draws (id, names, promo, formation, campus): never an
 * email, a role or a photo reference. A query under `PERSON_SEARCH_MIN` characters returns nothing.
 */
export function searchPeople(db: DatabaseInstance, search: PeopleSearch): PersonOption[] {
  log.debug('people search', {
    length: search.q.length,
    exclude: search.exclude.length,
    notInAssociation: search.notInAssociation,
    limit: search.limit,
  });
  if (search.q.length < PERSON_SEARCH_MIN) {
    log.debug('people search: query too short, nothing returned');
    return [];
  }
  const words = search.q.split(/\s+/).filter(Boolean);
  const where: string[] = [];
  const args: Array<string | number> = [];
  for (const word of words) {
    const like = `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    where.push(
      `(u.name LIKE ? ESCAPE '\\' OR u.first_name LIKE ? ESCAPE '\\' OR u.last_name LIKE ? ESCAPE '\\')`
    );
    args.push(like, like, like);
  }
  if (search.exclude.length > 0) {
    where.push(`u.id_user NOT IN (${search.exclude.map(() => '?').join(', ')})`);
    args.push(...search.exclude);
  }
  if (search.notInAssociation) {
    where.push(
      `NOT EXISTS (SELECT 1 FROM association_members m
                    WHERE m.association_id = ? AND m.id_user = u.id_user)`
    );
    args.push(search.notInAssociation);
  }
  const rows = db
    .prepare(
      `SELECT u.id_user, u.name, u.first_name, u.last_name, u.promo, u.formation, u.campus
         FROM users u
        WHERE ${where.join(' AND ')}
        ORDER BY u.name COLLATE NOCASE, u.id_user
        LIMIT ?`
    )
    .all(...args, search.limit) as PersonOption[];
  log.debug('people search: done', { found: rows.length });
  return rows;
}
