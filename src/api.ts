import { invoke } from "@tauri-apps/api/core";

// These mirror the Rust types in src-tauri/src/library.rs, image_file.rs, playlists.rs, rename.rs,
// scan.rs and tags.rs.

export interface Folder {
  id: number;
  parentId: number | null;
  path: string;
  isRoot: boolean;
  /** Photos directly inside, not counting subfolders. */
  photoCount: number;
  /** How many of those match the filter. */
  matchCount: number;
  /** Thumbnail of the first photo directly inside. */
  cover: string | null;
  tagIds: number[];
}

/** A photo or a video. */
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
  /** Whether it is a video, rather than a photo. */
  video: boolean;
  durationMs: number | null;
  /** Where to continue a video that was left partway. */
  resumeMs: number | null;
  tagIds: number[];
  /** Tells apart two of the same video in a playlist. Only set there. */
  itemId?: number;
}

export interface Playlist {
  id: number;
  name: string;
  /** How many of its videos can be played now. */
  count: number;
  /** How many are not in the library at the moment. */
  missing: number;
}

export type PlaylistItem = Photo & { itemId: number };

export interface Tag {
  id: number;
  name: string;
  /** How many photos and folders in the library have it. */
  uses: number;
}

/** Shows only one kind of file, and only what has these tags if there are any. */
export interface Filter {
  tagIds: number[];
  /** Whether every tag is needed, rather than any of them. */
  matchAll: boolean;
  kind: Kind;
}

export type Kind = "all" | "photos" | "videos";

export type Sort = "name" | "nameDescending" | "newest" | "oldest";

/** Which photos to list. With a filter, subfolders are included. */
export interface Query {
  folderId: number | null;
  filter: Filter;
  sort: Sort;
  /** Photos to list even if they no longer match the filter. */
  keep: number[];
}

/** A new file name for a photo. */
export interface Rename {
  id: number;
  name: string;
}

/** Why a photo cannot have its new name. */
export interface RenameProblem {
  id: number;
  message: string;
}

export interface Renamed {
  /** Identifies the batch, to undo it. */
  batch: number;
  count: number;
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
  listFolders: (filter: Filter) => invoke<Folder[]>("list_folders", { filter }),
  listPhotos: (query: Query) => invoke<Photo[]>("list_photos", { query }),
  photoDetails: (id: number) => invoke<PhotoDetails>("photo_details", { id }),
  listTags: () => invoke<Tag[]>("list_tags"),
  addTag: (targets: Targets, name: string) => invoke<void>("add_tag", { targets, name }),
  removeTag: (targets: Targets, tagId: number) => invoke<void>("remove_tag", { targets, tagId }),
  listPlaylists: () => invoke<Playlist[]>("list_playlists"),
  playlistItems: (id: number) => invoke<PlaylistItem[]>("playlist_items", { id }),
  createPlaylist: (name: string) => invoke<number>("create_playlist", { name }),
  renamePlaylist: (id: number, name: string) => invoke<void>("rename_playlist", { id, name }),
  deletePlaylist: (id: number) => invoke<void>("delete_playlist", { id }),
  /** Returns how many were added. */
  addToPlaylist: (id: number, photoIds: number[]) =>
    invoke<number>("add_to_playlist", { id, photoIds }),
  removeFromPlaylist: (itemId: number) => invoke<void>("remove_from_playlist", { itemId }),
  reorderPlaylist: (id: number, itemIds: number[]) =>
    invoke<void>("reorder_playlist", { id, itemIds }),
  setResume: (photoId: number, ms: number | null) => invoke<void>("set_resume", { photoId, ms }),
  checkRename: (renames: Rename[]) => invoke<RenameProblem[]>("check_rename", { renames }),
  renamePhotos: (renames: Rename[]) => invoke<Renamed>("rename_photos", { renames }),
  lastRename: (folderId: number) => invoke<Renamed | null>("last_rename", { folderId }),
  undoRename: (batch: number) => invoke<number>("undo_rename", { batch }),
  openInDefaultApp: (id: number) => invoke<void>("open_in_default_app", { id }),
  addFolder: (path: string) => invoke<number>("add_folder", { path }),
  removeFolder: (id: number) => invoke<void>("remove_folder", { id }),
  scanFolder: (id: number) => invoke<ScanSummary>("scan_folder", { id }),
};
