import { m } from '#lib/paraglide/messages.js';
import { campusName } from '#lib/campus.ts';
import type { SelectionRowRef } from '#lib/album-selection.ts';

/** The words of one row of a selection (Paraglide; `personName` names a `user` row). */
export function rowLabel(row: SelectionRowRef, personName?: (id: string) => string): string {
  switch (row.kind) {
    case 'campus':
      return m.sel_row_campus({ campus: campusName(row.campus) });
    case 'formation':
      return m.sel_row_formation({ formation: row.formation });
    case 'promo':
      return m.sel_row_promo({ promo: row.promo });
    case 'pair':
      return m.sel_row_pair({ formation: row.formation, promo: row.promo });
    case 'user':
      return personName ? personName(row.id) : row.id;
  }
}
