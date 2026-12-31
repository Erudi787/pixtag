/** What is open: a folder, or a playlist or page instead of it, and the ticked tags. */
export interface Place {
  folder: number | null;
  playlist: number | null;
  page: "missing" | "tags" | null;
  tagIds: number[];
}

export function samePlace(a: Place, b: Place): boolean {
  return (
    a.folder === b.folder &&
    a.playlist === b.playlist &&
    a.page === b.page &&
    a.tagIds.length === b.tagIds.length &&
    a.tagIds.every((id) => b.tagIds.includes(id))
  );
}

/** Whether going back should return to `from`. Ticking more tags is part of the same search. */
export function isStep(from: Place, to: Place): boolean {
  const moved = from.folder !== to.folder || from.playlist !== to.playlist || from.page !== to.page;
  return moved || (from.tagIds.length === 0 && to.tagIds.length > 0);
}
