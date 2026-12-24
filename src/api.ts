import { invoke } from "@tauri-apps/api/core";

// These mirror the Rust types in src-tauri/src/library.rs, image_file.rs, scan.rs and tags.rs.

export interface Folder {
  id: number;
  parentId: number | null;
  path: string;
  isRoot: boolean;
  /** Photos directly inside, not counting subfolders. */
  photoCount: number;
  /** Thumbnail of the first photo directly inside. */
  cover: string | null;
  tagIds: number[];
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
  /** Changes when the file's content does. */
  hash: string;
  tagIds: number[];
}

export interface Tag {
  id: number;
  name: string;
  /** How many photos and folders in the library have it. */
  uses: number;
}

/** What to tag. */
export interface Targets {
  photoIds: number[];
  folderIds: number[];
}

export interface PhotoDetails {
  size: number;
  modifiedMs: number;
  takenAt: string | null;
  camera: string | null;
  lens: string | null;
  aperture: string | null;
  shutter: string | null;
  iso: string | null;
  focalLength: string | null;
}

export interface ScanProgress {
  stage: "reading" | "thumbnails";
  done: number;
  total: number;
}

export interface ScanSummary {
  added: number;
  /** Known from before, and back after being missing or removed. */
  returned: number;
  changed: number;
  moved: number;
  missing: number;
  failed: number;
  cloudOnly: number;
}

export const api = {
  listFolders: () => invoke<Folder[]>("list_folders"),
  listPhotos: (folderId: number | null) => invoke<Photo[]>("list_photos", { folderId }),
  photoDetails: (id: number) => invoke<PhotoDetails>("photo_details", { id }),
  listTags: () => invoke<Tag[]>("list_tags"),
  addTag: (targets: Targets, name: string) => invoke<void>("add_tag", { targets, name }),
  removeTag: (targets: Targets, tagId: number) => invoke<void>("remove_tag", { targets, tagId }),
  addFolder: (path: string) => invoke<number>("add_folder", { path }),
  removeFolder: (id: number) => invoke<void>("remove_folder", { id }),
  scanFolder: (id: number) => invoke<ScanSummary>("scan_folder", { id }),
};
