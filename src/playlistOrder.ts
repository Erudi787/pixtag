import type { Kind, PlaylistItem } from "./api";

/** How a playlist is shown and played. `own` is the order the user gave it. */
export type PlaylistSort = keyof typeof PLAYLIST_SORTS;

export const PLAYLIST_SORTS = {
  own: "My order",
  name: "Name, A to Z",
  nameDescending: "Name, Z to A",
  addedLast: "Last added first",
  addedFirst: "First added first",
  modifiedLast: "Last modified first",
  modifiedFirst: "First modified first",
  longest: "Longest first",
  shortest: "Shortest first",
};

export interface PlaylistFilter {
  kind: Kind;
  tagId: number | null;
}

const names = new Intl.Collator(undefined, { numeric: true });
const byName = (a: PlaylistItem, b: PlaylistItem) => names.compare(a.name, b.name);
const byLength = (a: PlaylistItem, b: PlaylistItem) => (a.durationMs ?? 0) - (b.durationMs ?? 0);

const COMPARE: Record<PlaylistSort, ((a: PlaylistItem, b: PlaylistItem) => number) | null> = {
  own: null,
  name: byName,
  nameDescending: (a, b) => byName(b, a),
  // Their ids count up.
  addedLast: (a, b) => b.itemId - a.itemId,
  addedFirst: (a, b) => a.itemId - b.itemId,
  modifiedLast: (a, b) => b.modifiedMs - a.modifiedMs,
  modifiedFirst: (a, b) => a.modifiedMs - b.modifiedMs,
  longest: (a, b) => byLength(b, a),
  shortest: byLength,
};

/** What to show of a playlist, in which order. `keep` has files to show regardless. */
export function arrangeItems(
  items: PlaylistItem[],
  sort: PlaylistSort,
  { kind, tagId }: PlaylistFilter,
  keep: number[],
): PlaylistItem[] {
  const shown = items.filter(
    (item) =>
      keep.includes(item.id) ||
      ((kind === "all" || item.video === (kind === "videos")) &&
        (tagId === null || item.tagIds.includes(tagId))),
  );
  const compare = COMPARE[sort];
  return compare ? shown.sort(compare) : shown;
}

const SORTS_KEY = "playlistSorts";

/** The order chosen for each playlist, by its id. */
export function savedPlaylistSorts(): Record<number, PlaylistSort> {
  try {
    const saved: Record<number, string> = JSON.parse(localStorage.getItem(SORTS_KEY) ?? "{}");
    return Object.fromEntries(
      Object.entries(saved).filter(([, sort]) => Object.hasOwn(PLAYLIST_SORTS, sort)),
    ) as Record<number, PlaylistSort>;
  } catch {
    return {};
  }
}

export function savePlaylistSorts(sorts: Record<number, PlaylistSort>) {
  localStorage.setItem(SORTS_KEY, JSON.stringify(sorts));
}
