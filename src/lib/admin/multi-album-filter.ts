/** One asset of the deep scan that sits in several albums (what the admin list needs of it). */
export interface MultiAlbumRow {
  id: string;
  fileName: string;
  type: string;
  albums: Array<{ id: string; name: string }>;
}

/**
 * The scan's assets whose file name or one of whose album names contains every word of `q` (case
 * and accents ignored). An empty query keeps everything.
 */
export function filterMultiAlbum<T extends MultiAlbumRow>(rows: readonly T[], q: string): T[] {
  const fold = (text: string) =>
    text
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return [...rows];
  }
  return rows.filter((row) => {
    const haystack = fold([row.fileName, ...row.albums.map((a) => a.name)].join(' '));
    return words.every((word) => haystack.includes(word));
  });
}
