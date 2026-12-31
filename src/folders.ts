import type { Filter, Folder, Kind, ScanSummary } from "./api";

export const KINDS: Record<Kind, string> = {
  all: "Photos and videos",
  photos: "Photos only",
  videos: "Videos only",
};

export interface FolderNode {
  id: number;
  name: string;
  path: string;
  isRoot: boolean;
  /** Photos inside, including subfolders. */
  total: number;
  /** Photos and folders inside that match the filter, including subfolders. */
  matches: number;
  /** Whether the folder itself matches the filter. */
  isMatch: boolean;
  /** Thumbnail to represent the folder, from a subfolder if need be. */
  cover: string | null;
  tagIds: number[];
  children: FolderNode[];
}

export function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

export function parentPath(path: string): string {
  return path.replace(/[\\/][^\\/]*$/, "");
}

/** Nests folders under their parents. */
export function buildTree(folders: Folder[], filter: Filter): FolderNode[] {
  const byParent = new Map<number | null, Folder[]>();
  for (const folder of folders) {
    const siblings = byParent.get(folder.parentId);
    if (siblings) siblings.push(folder);
    else byParent.set(folder.parentId, [folder]);
  }
  const build = (parentId: number | null): FolderNode[] =>
    (byParent.get(parentId) ?? []).map((folder) => {
      const children = build(folder.id);
      return {
        id: folder.id,
        name: folderName(folder.path),
        path: folder.path,
        isRoot: folder.isRoot,
        total: children.reduce((sum, child) => sum + child.total, folder.photoCount),
        matches: children.reduce(
          (sum, child) => sum + child.matches + Number(child.isMatch),
          folder.matchCount,
        ),
        isMatch: matches(filter, folder.tagIds),
        cover: folder.cover ?? children.find((child) => child.cover)?.cover ?? null,
        tagIds: folder.tagIds,
        children,
      };
    });
  return build(null);
}

function matches({ tagIds, matchAll }: Filter, own: number[]): boolean {
  if (tagIds.length === 0) return false;
  const has = (id: number) => own.includes(id);
  return matchAll ? tagIds.every(has) : tagIds.some(has);
}

/** These folders and every folder inside them, in tree order. */
export function flatten(nodes: FolderNode[]): FolderNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children)]);
}

/** The folder with this id, preceded by the folders it is inside. */
export function pathTo(tree: FolderNode[], id: number | null): FolderNode[] {
  for (const node of tree) {
    if (node.id === id) return [node];
    const below = pathTo(node.children, id);
    if (below.length > 0) return [node, ...below];
  }
  return [];
}

export function plural(count: number, noun: string): string {
  return `${count.toLocaleString()} ${noun}${count === 1 ? "" : "s"}`;
}

/** Such as "3 photos and 1 video". */
export function countFiles(files: { video: boolean }[]): string {
  const videos = files.filter((file) => file.video).length;
  const photos = files.length - videos;
  if (videos === 0) return plural(photos, "photo");
  return [photos && plural(photos, "photo"), plural(videos, "video")].filter(Boolean).join(" and ");
}

/** Such as 1:05 or 1:02:03. */
export function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const parts = [Math.floor(seconds / 60) % 60, seconds % 60];
  if (seconds >= 3600) parts.unshift(Math.floor(seconds / 3600));
  return parts.map((part, i) => (i ? String(part).padStart(2, "0") : part)).join(":");
}

/** Whether a scan found anything that was not known yet. */
export function hasChanges(s: ScanSummary): boolean {
  return s.added + s.returned + s.moved + s.changed + s.missing > 0;
}

export function describeScan(s: ScanSummary): string {
  const parts = [
    s.added && `${s.added.toLocaleString()} added`,
    s.returned && `${s.returned.toLocaleString()} back again`,
    s.moved && `${s.moved.toLocaleString()} moved or renamed`,
    s.changed && `${s.changed.toLocaleString()} edited`,
    s.missing && `${s.missing.toLocaleString()} no longer there`,
    s.failed && `${s.failed.toLocaleString()} could not be read`,
    s.cloudOnly && `${s.cloudOnly.toLocaleString()} skipped (cloud only, not downloaded)`,
  ].filter(Boolean);
  return parts.length ? `Scan finished: ${parts.join(", ")}.` : "Scan finished. Nothing changed.";
}
