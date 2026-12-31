# pixtag

A desktop photo and video viewer for tagging, filtering and batch-renaming local files. Built with Tauri 2 (Rust), React and TypeScript.

![A folder of photos in pixtag, with its tags on the left](docs/grid.jpg)

## Install

Download the installer from the [latest release](https://github.com/Erudi787/pixtag/releases/latest) and run it. It needs Windows 10 or 11, and no administrator rights.

The installer is not signed, so Windows may say that it protected your PC. If you downloaded it from this page, click **More info**, then **Run anyway**.

A newer version installs over the old one and keeps your library. Uninstalling keeps it too, unless you tick the box to delete the application data. That box only covers the default location, not a folder you chose under **Data location**.

When pixtag opens, it asks GitHub once whether there is a newer version. If there is, a line in the left panel says so, only the first time. Nothing about you or your files is sent, and nothing is downloaded or installed by itself.

## Roadmap

- [x] **1. Setup:** Tauri + React + TypeScript project that builds and launches
- [x] **2. Scan and grid:** add a folder, index it in SQLite, show a cached thumbnail grid
- [x] **3. Viewer:** full-size view, keyboard navigation, zoom and pan, EXIF panel
- [x] **4. Tags:** tag photos and folders, with autocomplete and bulk tagging
- [x] **5. Filter and sort:** combine tags with AND/OR, folder tree with match counts, sort by date or name
- [x] **6. Batch rename:** replace, prefix, suffix or insert, with number or letter counters, live preview, conflict checks and undo
- [x] **7. Videos:** play, seek, change speed, zoom, unwrap VR videos, and list them with or without photos
- [x] **8. Playlists:** play videos in your own order, with loop, shuffle and a queue, and continue where you left off
- [x] **9. Polish:** notice changes in folders by itself, clear up missing files, and choose where data is stored
- [x] **10. Version 1:** HEIC photos, renaming and merging tags, photos in playlists, and an installer

## Design

- Photos and videos stay where they are on disk. Tags live in a local SQLite database, not in the image files.
- Photos are matched by a quick content hash, so tags survive when a file is moved or renamed and its folder is scanned again. Tags on a renamed folder follow its photos.
- Only batch rename touches your files, and it changes nothing but their names. Scanning just reads them. OneDrive photos that are not on this computer are skipped, not downloaded.
- Everything runs locally, with no account or cloud service. The only thing pixtag goes online for is to ask GitHub for its newest version, and to download it when you choose to update.

## Tagging

Right-click a photo, video or folder and choose **Edit tags**. To tag several at once, tick their circles, or use Ctrl+click and Shift+click, then press `T`. To add several tags in one go, separate them with a semicolon, such as `beach; summer`. **Done** adds what you typed and closes the window, Enter adds it and lets you type another. A folder's tags belong to the folder itself, not to the photos inside.

Removing a folder from pixtag keeps its tags in the database, so they return if you add it again.

To make tags before anything has them, click **New** next to **Tags** in the left panel. Those stay until you delete them. Other tags go away when nothing has them any more. Spaces around a semicolon do not matter: `beach;summer` and `beach; summer` are the same.

To rename, merge or delete tags, click **Manage** next to **Tags** in the left panel, or right-click a tag there. Giving a tag the name of another one merges the two, after asking. That and deleting cannot be undone.

| Key in the grid | Action |
|---|---|
| `T` | Tag the selection, or the focused photo or folder |
| Ctrl+A | Select all photos shown |
| `A` | Add what is selected, or the focused photo, video or folder, to a playlist |
| Backspace, Esc, Alt+Left, or the back button of a mouse | Go back to what was open before. With a selection, Esc clears that first |

## Filtering and sorting

The left panel lists the tags that are used in the open folder and its subfolders. Tick some to show only the photos and folders that have them. With two or more tags, choose whether to match all or any of them. Folder counts then show how much matches inside. **Clear** next to **Tags** unticks them all, and going back returns to the folder as it was before you ticked any.

To see only photos or only videos, use the list next to the sort order. It works together with tags.

Photos are sorted by name unless you pick another order, which pixtag remembers. Photos without a camera date use the date the file was last modified.

## Changes on disk

pixtag notices when files in your folders are added, moved, renamed, edited or deleted, and catches up a few seconds later. It also checks each folder when it starts. **Rescan** is there for drives that were not connected, network drives that do not report changes, and to try failed previews again.

Files that are gone appear under **Missing files** in the left panel. pixtag keeps their tags and places in playlists: if you moved them, add the folder they are in now and they are recognized. If they are gone for good, **Forget** clears what pixtag knows about them. It never deletes a file, and leaves alone what is back or on a drive that is not connected. Files of folders that you removed from pixtag are not listed.

## Batch rename

Open a folder and press F2, or click **Rename**, to rename the selected photos, or all of them if none are selected. Photos in subfolders are never included. Videos are renamed too, and share the count with photos.

- Replace the old name, or add a prefix, suffix or text at any position.
- Count with numbers (`01`, `02`) or letters (`a` to `z`, then `aa`), in the order shown. Drag photos in the list to change the order.
- Every new name is shown first. Names that are taken, repeated or not allowed by Windows have to be fixed before you can rename.
- Undo the last rename in a folder from the same window, even after a restart, as long as those photos have not been renamed, moved or deleted since.

A rename happens completely or not at all, and never replaces another file. If pixtag is closed or crashes midway, it finishes or reverts the rename the next time it starts. Until then, some photos may have names like `.pixtag-1-0.tmp`: do not delete those. Other files with the same name, such as RAW files, are not renamed along.

## Viewer shortcuts

| Key | Action |
|---|---|
| `P` / `N` | Previous / next photo or video |
| Left / Right | On a photo: previous / next. On a video: back / forward 10 seconds |
| Home / End | First / last photo or video |
| Mouse wheel, `+` / `-` | Zoom |
| Double-click | Switch between fit and actual size |
| `0` / `1` | Fit to window / actual size |
| `T` | Tags |
| `A` | Add to a playlist |
| `I` | Info |
| `F` or F11 | Full screen |
| Esc or Backspace | Leave full screen, then close |

Wide photos and videos get the whole window: the bars lie over them, and fade when the mouse rests for a moment. Full screen gives them the whole screen. Small photos are enlarged to fit, up to three times their size.

And for videos:

| Key | Action |
|---|---|
| Space, `K` or click | Play / pause |
| `J` / `L` | Back / forward 30 seconds |
| `[` / `]`, or `<` / `>` | Slower / faster, from 0.25× to 4× |
| Up / Down | Volume |
| `M` | Mute |
| `V` | Unwrap as a VR video, or show it as it is |
| `R` | Loop: off or this video |

And in a playlist, for photos too:

| Key | Action |
|---|---|
| Space or `K` | Play / pause |
| `R` | Loop: off, the playlist, or what is shown |
| `S` | Shuffle |
| `Q` | Show what plays next |

Hold the mouse over the progress bar to see a preview of that moment, and click to go there.

To change how far Left and Right jump, pick from 1 to 60 seconds in the player bar. pixtag remembers it. If you hold an arrow key to pass photos, it stops at the first video. On a video that pixtag can't play, the arrow keys move on, as with photos.

Drag a zoomed-in video to move it, as with photos. The speed stays the same for the next video, until you leave the viewer. The volume is remembered.

Turn on **Autoplay** in the player bar to go on to the next video in a folder when one ends. It passes photos, and pixtag remembers it.

If you leave a video of a minute or longer partway, it continues there the next time you open it. **Start over** goes back to the beginning. Videos that start by themselves, through autoplay or in a playlist, always start at the beginning.

## Playlists

Select photos or videos in a folder and press `A`, or right-click one, to add them to a playlist or a new one. Right-click a folder to add everything in it, subfolders included; with tags ticked, a folder in the left panel only adds what has them. A playlist can mix both, from different folders, and have the same one more than once.

Open a playlist from the left panel to play or shuffle it. Drag its rows by their handle to change the order. Alt+click a row, or right-click it, to see its details, move it to the top or the end, add it once more, edit its tags, or open its folder.

Alt+click a playlist in the left panel, or right-click it, to rename or delete it. Its files stay where they are.

Above the list, sort a playlist by name, when things were added or modified, or length, and show only photos, videos, or what has a tag. It then plays the way it is shown. pixtag remembers how each playlist is sorted, and **My order** brings back the order you made. **Keep as my order** replaces that one, after asking.

Deleting a playlist, or removing something from one, never touches the files.

Playlists go on by themselves, passing any file that pixtag cannot show. Photos stay for 5 seconds, or as long as you choose in the bar below them, from 2 to 60 seconds. They wait while you are zoomed in. Loop and shuffle last until you leave the viewer. Shuffling does not change the order of the playlist itself.

Like tags, playlists follow files that are moved or renamed. A file that is missing keeps its place for when it returns.

## VR videos

Press `V`, or click **VR**, to see a 180° or 360° video as a normal picture instead of a stretched or doubled one. Drag to look around, and zoom as usual. `0` or a double-click on a zoomed view looks straight ahead again. No headset is needed, and headsets are not supported.

Files marked in their name, such as `trip_180_LR.mp4` or `trip_360_TB.mp4`, open that way by themselves. For others, pixtag guesses the type from the shape of the video and the picture on screen. If it looks wrong, choose another type from the list next to **VR**. pixtag remembers that until you leave the viewer. Fisheye VR videos are not supported.

Videos with two pictures, one for each eye, show the left or top one. If a batch rename would remove the marks from names, pixtag says so first.

## Supported files

Photos: JPG, PNG, WebP, GIF, BMP and HEIC. pixtag reads HEIC photos by itself, so Windows needs no extra codec. HEIC photos with 10-bit colour, AVIF and RAW are not supported.

Videos: MP4, MOV, MKV and WebM with H.264, VP9 or AV1 video play in pixtag. HEVC (H.265), which many phones record, needs a decoder that Windows does not always have. AVI, WMV, MPG, MTS, 3GP and FLV files can be listed, tagged and renamed, but usually not played. For any video that pixtag can't play, it offers to open it in your default player.

Video previews and lengths come from Windows. If a video shows "No preview", rescan its folder: Windows sometimes fails the first time. Folders that were added before pixtag knew videos also need a rescan to show them.

## Where data is stored

The database and thumbnails go in the operating system's local app data folder. To keep them elsewhere, such as on a bigger drive, click **Data location** in the left panel and choose a folder.

pixtag copies its data there, checks the copy, and then switches. The old folder stays until you delete it. If the chosen folder already has a pixtag library, pixtag opens that one instead.

The choice is saved in `.pixtag/config.json` in your home folder:

```json
{ "dataDir": "D:\\pixtag-data" }
```

The `PIXTAG_DATA_DIR` environment variable overrides this, which is handy for testing. If the folder is unavailable, pixtag says so instead of opening an empty library. `PIXTAG_CONFIG_DIR` moves the config file itself, also for testing.

Thumbnails are made once per photo and kept in the `thumbs` folder there, even after you remove a folder from pixtag, so adding it again takes seconds. You can delete `thumbs` to free space while pixtag is closed; rescanning a folder makes its thumbnails again.

## Updates

When pixtag opens, it looks for a newer version in the background. If there is one, a line in the left panel says so, once for each version. Click it and choose **Update**: pixtag downloads the new version, closes, installs it and opens again. Nothing is downloaded before that. To look for an update yourself, click the version number at the bottom of the left panel.

Every update is signed, and pixtag refuses one that is not. Version 1.0.0 and older cannot update themselves: download the [newest installer](https://github.com/Erudi787/pixtag/releases/latest) once and run it. Your library stays.

## Development

Requirements: Node.js 22+, Rust (stable) and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS. Developed on Windows 11; other platforms are untested.

```sh
npm install
npm run tauri dev     # run the app with hot reload
npm run tauri build   # build an installer
```

In `src-tauri`, `cargo test` runs the backend tests. The icons in the interface are from [Phosphor Icons](https://phosphoricons.com). The app icon is drawn in `src-tauri/icons/icon.svg`; `npx tauri icon` makes the other sizes from it.

Releases are built with `npm run release`. It signs the installer with the key in `TAURI_SIGNING_PRIVATE_KEY`, and writes `latest.json`, which tells installed copies about the new version. Attach both, from `src-tauri/target/release/bundle/nsis`, to a GitHub release tagged `v` and the version.

`npm run notices` updates `THIRD-PARTY-NOTICES.txt`, which comes with the app. Run it after changing dependencies.

## License

[MIT](LICENSE). The libraries that come with the app keep their own licences, listed in [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).
