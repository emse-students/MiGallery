import type { DatabaseInstance } from '#lib/db/database.ts';
import {
  emptyAudienceDefault,
  parseAudienceDefault,
  type AudienceDefault,
} from '#lib/association-audience.ts';
import { uniqueFormations } from '#lib/album-wizard.ts';
import { createLogger } from '#lib/server/logger.ts';

const log = createLogger('association-audience');

/** The formations offered when no account names one yet (the same list the album options start from). */
export const DEFAULT_FORMATIONS = ['ICM', 'ISMIN', 'FISA', 'Autre'];

/** The formations MiGallery knows: the built-in ones plus every formation an account carries. */
export function knownFormations(db: DatabaseInstance): string[] {
  const rows = db
    .prepare(
      "SELECT DISTINCT trim(formation) AS f FROM users WHERE trim(COALESCE(formation, '')) <> ''"
    )
    .all() as { f: string }[];
  return uniqueFormations([...DEFAULT_FORMATIONS, ...rows.map((r) => r.f)]).sort((a, b) =>
    a.localeCompare(b)
  );
}

interface Row {
  association_id: string;
  formations: string;
  promo_back: number;
}

/** A stored row as an audience; a corrupt row reads as "no default" and says so. */
function fromRow(row: Row): AudienceDefault | null {
  let formations: unknown;
  try {
    formations = JSON.parse(row.formations);
  } catch (e) {
    log.error('audience default unreadable, treated as none', {
      association: row.association_id,
      error: (e as Error).message,
    });
    return null;
  }
  const parsed = parseAudienceDefault({ formations, promoBack: row.promo_back });
  if (!parsed) {
    log.error('audience default invalid, treated as none', { association: row.association_id });
  }
  return parsed;
}

/** Every association's default audience, by association id (an association with none is absent). */
export function listAudienceDefaults(db: DatabaseInstance): Record<string, AudienceDefault> {
  log.debug('listing the audience defaults');
  const rows = db
    .prepare('SELECT association_id, formations, promo_back FROM association_audience_defaults')
    .all() as Row[];
  const out: Record<string, AudienceDefault> = {};
  for (const row of rows) {
    const parsed = fromRow(row);
    if (parsed && parsed.formations.length > 0) {
      out[row.association_id] = parsed;
    }
  }
  return out;
}

/** One association's default audience; the empty one (no formation, window N-3) when it has none. */
export function getAudienceDefault(db: DatabaseInstance, associationId: string): AudienceDefault {
  const row = db
    .prepare(
      'SELECT association_id, formations, promo_back FROM association_audience_defaults WHERE association_id = ?'
    )
    .get(associationId) as Row | undefined;
  return (row && fromRow(row)) || emptyAudienceDefault();
}

/** The result of a write: the stored audience, or `association-unknown`. */
export type AudienceWriteResult =
  | { ok: true; audience: AudienceDefault }
  | { ok: false; refusal: 'association-unknown' };

/**
 * Store an association's default audience (an upsert; no formation keeps the window and clears
 * the default). Refused for an association that does not exist.
 */
export function setAudienceDefault(
  db: DatabaseInstance,
  associationId: string,
  audience: AudienceDefault
): AudienceWriteResult {
  log.debug('setting an audience default', {
    association: associationId,
    formations: audience.formations.length,
    promoBack: audience.promoBack,
  });
  const exists = db.prepare('SELECT 1 FROM associations WHERE id = ?').get(associationId);
  if (!exists) {
    log.warn('audience default refused: unknown association', { association: associationId });
    return { ok: false, refusal: 'association-unknown' };
  }
  db.prepare(
    `INSERT INTO association_audience_defaults (association_id, formations, promo_back, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(association_id) DO UPDATE SET
       formations = excluded.formations, promo_back = excluded.promo_back, updated_at = excluded.updated_at`
  ).run(associationId, JSON.stringify(audience.formations), audience.promoBack, Date.now());
  return { ok: true, audience };
}
