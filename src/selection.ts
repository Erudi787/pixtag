import type { Targets } from "./api";

/** Keys of the selected photos and folders. */
export type Selection = ReadonlySet<string>;

export const photoKey = (id: number) => `p${id}`;
export const folderKey = (id: number) => `f${id}`;

export function toTargets(keys: Iterable<string>): Targets {
  const targets: Targets = { photoIds: [], folderIds: [] };
  for (const key of keys) {
    (key[0] === "p" ? targets.photoIds : targets.folderIds).push(Number(key.slice(1)));
  }
  return targets;
}
