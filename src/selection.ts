import type { Photo, Targets } from "./api";

/** Keys of the selected photos and folders. */
export type Selection = ReadonlySet<string>;

export const photoKey = (id: number) => `p${id}`;
export const folderKey = (id: number) => `f${id}`;

/** Tells apart what is in a list, even two of the same video in a playlist. */
export const entryKey = (photo: Photo) =>
  photo.itemId === undefined ? photoKey(photo.id) : `i${photo.itemId}`;

export function toTargets(keys: Iterable<string>): Targets {
  const targets: Targets = { photoIds: [], folderIds: [] };
  for (const key of keys) {
    (key[0] === "p" ? targets.photoIds : targets.folderIds).push(Number(key.slice(1)));
  }
  return targets;
}
