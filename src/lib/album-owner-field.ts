/**
 * The pure half of the "Associations" field, shared by the creation wizard and the album editor
 * (docs/wiki/governance.md, "Co-ownership"). No DOM, so a test drives every case. The server
 * re-checks all of it (`album-owners.ts`): this module only keeps the screen from offering what
 * the route would refuse.
 */

/** An association the field lists. */
export interface OwnerChoice {
  id: string;
  name: string;
}

/**
 * Tick or untick an association. An album always keeps at least one owner, so unticking the last
 * one is a no-op (the list is returned as it was). Order of ticking is kept: the first stays first.
 */
export function toggleOwner(selected: readonly string[], id: string): string[] {
  if (selected.includes(id)) {
    return selected.length > 1 ? selected.filter((s) => s !== id) : [...selected];
  }
  return [...selected, id];
}

/** What the editor sends to `PATCH /api/albums/[id]`: a delta against the owners it loaded. */
export function ownerDelta(
  original: readonly string[],
  selected: readonly string[]
): { ownersAdd: string[]; ownersRemove: string[] } {
  return {
    ownersAdd: selected.filter((id) => !original.includes(id)),
    ownersRemove: original.filter((id) => !selected.includes(id)),
  };
}

/** The names of `ids` among `choices`, in the order of `ids` (an unknown id is skipped). */
export function ownerNames(choices: readonly OwnerChoice[], ids: readonly string[]): string[] {
  return ids
    .map((id) => choices.find((c) => c.id === id)?.name)
    .filter((n): n is string => n !== undefined);
}
