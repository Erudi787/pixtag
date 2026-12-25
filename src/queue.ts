import type { Photo } from "./api";
import { entryKey } from "./selection";

/** `off` stops at the end, `all` starts over there, and `one` repeats the same video. */
export type Loop = "off" | "all" | "one";

/** Keys of a list in random order, starting with the one being shown. */
export function shuffledKeys(photos: Photo[], first: Photo): string[] {
  const keys = photos.filter((photo) => photo !== first).map(entryKey);
  for (let i = keys.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [keys[i], keys[j]] = [keys[j], keys[i]];
  }
  return [entryKey(first), ...keys];
}

/** Puts a list in the order of `keys`, followed by anything new since. */
export function arrange(photos: Photo[], keys: string[] | null): Photo[] {
  if (!keys) return photos;
  const left = new Map(photos.map((photo) => [entryKey(photo), photo]));
  const known = keys.flatMap((key) => {
    const photo = left.get(key);
    left.delete(key);
    return photo ?? [];
  });
  return [...known, ...left.values()];
}
