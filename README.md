# pixtag

A desktop photo viewer for tagging, filtering and batch-renaming local photos. Built with Tauri 2 (Rust), React and TypeScript.

> **Status: early development.** You can add folders, browse their photos, view them full size, tag them, filter by tag and rename them in batches. `pixtag` is a working title.

## Roadmap

- [x] **1. Setup:** Tauri + React + TypeScript project that builds and launches
- [x] **2. Scan and grid:** add a folder, index it in SQLite, show a cached thumbnail grid
- [x] **3. Viewer:** full-size view, keyboard navigation, zoom and pan, EXIF panel
- [x] **4. Tags:** tag photos and folders, with autocomplete and bulk tagging
- [x] **5. Filter and sort:** combine tags with AND/OR, folder tree with match counts, sort by date or name
- [x] **6. Batch rename:** replace, prefix, suffix or insert, with number or letter counters, live preview, conflict checks and undo
- [ ] **7. Polish:** folder watching, missing-file handling, configurable data location

## Design

- Photos stay where they are on disk. Tags live in a local SQLite database, not in the image files.
- Photos are matched by a quick content hash, so tags survive when a file is moved or renamed and its folder is scanned again. Tags on a renamed folder follow its photos.
- Only batch rename touches your photo files, and it changes nothing but their names. Scanning just reads them. OneDrive photos that are not on this computer are skipped, not downloaded.
- Everything runs locally, with no account or cloud service.

## Tagging

Right-click a photo or folder to tag it. To tag several at once, tick their circles, or use Ctrl+click and Shift+click, then press `T`. A folder's tags belong to the folder itself, not to the photos inside.

Removing a folder from pixtag keeps its tags in the database, so they return if you add it again.

| Key in the grid | Action |
|---|---|
| `T` | Tag the selection, or the focused photo or folder |
| Ctrl+A | Select all photos shown |
| Esc | Clear the selection |

## Filtering and sorting

Tick tags in the left panel to show only the photos and folders that have them, in the open folder and its subfolders. With two or more tags, choose whether to match all or any of them. Folder counts then show how much matches inside.

Photos are sorted by name unless you pick another order, which pixtag remembers. Photos without a camera date use the date the file was last modified.

## Batch rename

Open a folder and press F2, or click **Rename**, to rename the selected photos, or all of them if none are selected. Photos in subfolders are never included.

- Replace the old name, or add a prefix, suffix or text at any position.
- Count with numbers (`01`, `02`) or letters (`a` to `z`, then `aa`), in the order shown. Drag photos in the list to change the order.
- Every new name is shown first. Names that are taken, repeated or not allowed by Windows have to be fixed before you can rename.
- Undo the last rename in a folder from the same window, even after a restart, as long as those photos have not been renamed, moved or deleted since.

A rename happens completely or not at all, and never replaces another file. If pixtag is closed or crashes midway, it finishes or reverts the rename the next time it starts. Until then, some photos may have names like `.pixtag-1-0.tmp`: do not delete those. Other files with the same name, such as RAW files or videos, are not renamed along.

## Viewer shortcuts

| Key | Action |
|---|---|
| Left / Right | Previous / next photo |
| Home / End | First / last photo |
| Mouse wheel, `+` / `-` | Zoom |
| Double-click | Switch between fit and actual size |
| `0` / `1` | Fit to window / actual size |
| `T` | Tags |
| `I` | Photo info |
| `F` or F11 | Full screen |
| Esc | Leave full screen, then close |

## Supported files

JPG, PNG, WebP, GIF and BMP. HEIC and RAW are not supported yet.

## Where data is stored

The database and thumbnails go in the operating system's local app data folder. To keep them elsewhere, such as on a bigger drive, create `.pixtag/config.json` in your home folder and restart the app:

```json
{ "dataDir": "D:\\pixtag-data" }
```

The `PIXTAG_DATA_DIR` environment variable overrides this, which is handy for testing. If the folder is unavailable, pixtag says so instead of opening an empty library.

Thumbnails are made once per photo and kept in the `thumbs` folder there, even after you remove a folder from pixtag, so adding it again takes seconds. You can delete `thumbs` to free space while pixtag is closed; rescanning a folder makes its thumbnails again.

## Development

Requirements: Node.js 22+, Rust (stable) and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS. Developed on Windows 11; other platforms are untested.

```sh
npm install
npm run tauri dev     # run the app with hot reload
npm run tauri build   # build an installer
```

In `src-tauri`, `cargo test` runs the backend tests.
