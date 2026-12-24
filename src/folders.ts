import type { Folder, ScanSummary } from "./api";

export interface FolderNode {
  id: number;
  name: string;
  path: string;
  isRoot: boolean;
  /** Photos inside, including subfolders. */
  total: number;
  children: FolderNode[];
}

export function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** Nests folders under their parents, dropping subfolders with no photos left. */
export function buildTree(folders: Folder[]): FolderNode[] {
  const byParent = new Map<number | null, Folder[]>();
  for (const folder of folders) {
    const siblings = byParent.get(folder.parentId);
    if (siblings) siblings.push(folder);
    else byParent.set(folder.parentId, [folder]);
  }
  const build = (parentId: number | null): FolderNode[] =>
    (byParent.get(parentId) ?? [])
      .map((folder) => {
        const children = build(folder.id);
        return {
          id: folder.id,
          name: folderName(folder.path),
          path: folder.path,
          isRoot: folder.isRoot,
          total: children.reduce((sum, child) => sum + child.total, folder.photoCount),
          children,
        };
      })
      .filter((node) => node.isRoot || node.total > 0);
  return build(null);
}

export function plural(count: number, noun: string): string {
  return `${count.toLocaleString()} ${noun}${count === 1 ? "" : "s"}`;
}

export function describeScan(s: ScanSummary): string {
  const parts = [
    s.added && `${s.added.toLocaleString()} added`,
    s.moved && `${s.moved.toLocaleString()} moved or renamed`,
    s.changed && `${s.changed.toLocaleString()} edited`,
    s.missing && `${s.missing.toLocaleString()} no longer there`,
    s.failed && `${s.failed.toLocaleString()} could not be read`,
    s.cloudOnly && `${s.cloudOnly.toLocaleString()} skipped (cloud only, not downloaded)`,
  ].filter(Boolean);
  return parts.length ? `Scan finished: ${parts.join(", ")}.` : "Scan finished. Nothing changed.";
}
