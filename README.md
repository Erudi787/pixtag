# pixtag

A desktop photo viewer for tagging, filtering and batch-renaming local photos. Built with Tauri 2 (Rust), React and TypeScript.

> **Status: early development.** The project is scaffolded and runs, but the photo features below are not built yet. `pixtag` is a working title.

## Roadmap

- [x] **1. Setup:** Tauri + React + TypeScript project that builds and launches
- [ ] **2. Scan and grid:** add a folder, index it in SQLite, show a cached thumbnail grid
- [ ] **3. Viewer:** full-size view, keyboard navigation, zoom and pan, EXIF panel
- [ ] **4. Tags:** tag photos and folders, with autocomplete and bulk tagging
- [ ] **5. Filter and sort:** combine tags with AND/OR, folder tree with match counts, sort by date or name
- [ ] **6. Batch rename:** replace, prefix, suffix or insert, with number or letter counters, live preview, conflict checks and undo
- [ ] **7. Polish:** folder watching, missing-file handling, configurable data location

## Planned design

- Photos stay where they are on disk. Tags live in a local SQLite database, not in the image files.
- Photos are matched by a quick content hash, so tags survive when a file is moved or renamed.
- Everything runs locally, with no account or cloud service.

## Development

Requirements: Node.js 22+, Rust (stable) and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS. Developed on Windows 11; other platforms are untested.

```sh
npm install
npm run tauri dev     # run the app with hot reload
npm run tauri build   # build an installer
```
