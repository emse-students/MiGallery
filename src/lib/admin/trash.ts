/** The purge date: the deletion date plus the bin's retention, as an ISO string (null when undated). */
export function purgeDate(deletedAt: string | null | undefined, trashDays: number): string | null {
  if (!deletedAt) {
    return null;
  }
  const t = Date.parse(deletedAt);
  if (Number.isNaN(t)) {
    return null;
  }
  return new Date(t + trashDays * 86_400_000).toISOString();
}
