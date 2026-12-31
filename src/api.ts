import { Channel, invoke } from "@tauri-apps/api/core";

// These mirror the Rust types in src-tauri/src/library.rs, image_file.rs, missing.rs, playlists.rs,
// rename.rs, scan.rs, storage.rs and tags.rs, and in lib.rs.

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
  /** Tells apart two of the same file in a playlist. Only set there. */
  itemId?: number;
}

export interface Playlist {
  id: number;
  name: string;
  /** How many of its files can be shown now. */
  count: number;
  /** How many are not in the library at the moment. */
  missing: number;
}

export type PlaylistItem = Photo & {
  itemId: number;
  /** When the file was last modified. */
  modifiedMs: number;
};

export interface DataLocation {
  path: string;
  /** Set by an environment variable, so it cannot be changed in the app. */
  isFixed: boolean;
  /** Whether the library there is open. */
  isOpen: boolean;
  bytes: number;
}

export interface Destination {
  path: string;
  /** Whether a pixtag library is there already. */
  existing: boolean;
}

/** A file that is gone from a folder in the library. */
export type MissingFile = Photo & {
  inPlaylist: boolean;
};

export interface Tag {
  id: number;
  name: string;
  /** How many photos and folders in the library have it. */
  uses: number;
  /** How many of those are inside the open folder. */
  usesHere: number;
  /** Whether nothing has it, not even files that are missing. */
  unused: boolean;
  /** Whether it was made on its own, and so stays when nothing has it. */
  kept: boolean;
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
  /** Whether to list what is in subfolders too, even without a filter. */
  deep?: boolean;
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
  stage: "reading" | "thumbnails" | "copying";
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
  /** Counts uses in this folder, or null for the whole library. */
  listTags: (folderId: number | null) => invoke<Tag[]>("list_tags", { folderId }),
  /** Makes tags that nothing has yet. Fails if there is no new one among them. */
  createTags: (names: string[]) => invoke<void>("create_tags", { names }),
  addTags: (targets: Targets, names: string[]) => invoke<void>("add_tags", { targets, names }),
  removeTag: (targets: Targets, tagId: number) => invoke<void>("remove_tag", { targets, tagId }),
  /** Fails if another tag has that name. */
  renameTag: (id: number, name: string) => invoke<void>("rename_tag", { id, name }),
  /** Gives everything tagged `from` the tag `into`, and deletes `from`. */
  mergeTags: (from: number, into: number) => invoke<void>("merge_tags", { from, into }),
  deleteTag: (id: number) => invoke<void>("delete_tag", { id }),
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
  countMissing: () => invoke<number>("count_missing"),
  missingFiles: () => invoke<MissingFile[]>("missing_files"),
  /** `kept` counts files that are back, or on a drive that is not connected. */
  forgetMissing: (ids: number[]) =>
    invoke<{ forgotten: number; kept: number }>("forget_missing", { ids }),
  dataLocation: () => invoke<DataLocation>("data_location"),
  /** Finds the folder to use when the user picks this one. Changes nothing. */
  checkDataLocation: (path: string) => invoke<Destination>("check_data_location", { path }),
  /** Preferences are what `localStorage` has, to bring along. */
  setDataLocation: (destination: Destination, preferences: Record<string, string>) =>
    invoke<void>("set_data_location", { ...destination, preferences }),
  checkRename: (renames: Rename[]) => invoke<RenameProblem[]>("check_rename", { renames }),
  renamePhotos: (renames: Rename[]) => invoke<Renamed>("rename_photos", { renames }),
  lastRename: (folderId: number) => invoke<Renamed | null>("last_rename", { folderId }),
  undoRename: (batch: number) => invoke<number>("undo_rename", { batch }),
  /** Returns the newest version if it is newer than this one. */
  checkUpdate: () => invoke<string | null>("check_update"),
  /** Downloads the version that was found, telling how many percent are done. */
  downloadUpdate: (onProgress: (percent: number) => void) =>
    invoke<void>("download_update", { onProgress: new Channel(onProgress) }),
  /** Closes pixtag to install what was downloaded, and opens it again. */
  installUpdate: () => invoke<void>("install_update"),
  openDownloads: () => invoke<void>("open_downloads"),
  openInDefaultApp: (id: number) => invoke<void>("open_in_default_app", { id }),
  addFolder: (path: string) => invoke<number>("add_folder", { path }),
  removeFolder: (id: number) => invoke<void>("remove_folder", { id }),
  /** With `retryFailed`, tries again to make thumbnails that failed before. */
  scanFolder: (id: number, retryFailed: boolean) =>
    invoke<ScanSummary>("scan_folder", { id, retryFailed }),
};
