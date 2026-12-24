import { invoke } from "@tauri-apps/api/core";

// These mirror the Rust types in src-tauri/src/library.rs and scan.rs.

export interface Folder {
  id: number;
  parentId: number | null;
  path: string;
  isRoot: boolean;
  /** Photos directly inside, not counting subfolders. */
  photoCount: number;
  /** Thumbnail of the first photo directly inside. */
  cover: string | null;
}

export interface Photo {
  id: number;
  name: string;
  path: string;
  width: number | null;
  height: number | null;
  date: string;
  thumb: string | null;
  thumbError: string | null;
}

export interface ScanProgress {
  stage: "reading" | "thumbnails";
  done: number;
  total: number;
}

export interface ScanSummary {
  added: number;
  changed: number;
  moved: number;
  missing: number;
  failed: number;
  cloudOnly: number;
}

export const api = {
  listFolders: () => invoke<Folder[]>("list_folders"),
  listPhotos: (folderId: number | null) => invoke<Photo[]>("list_photos", { folderId }),
  addFolder: (path: string) => invoke<number>("add_folder", { path }),
  removeFolder: (id: number) => invoke<void>("remove_folder", { id }),
  scanFolder: (id: number) => invoke<ScanSummary>("scan_folder", { id }),
};
