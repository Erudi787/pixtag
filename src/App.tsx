import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { listen } from "@tauri-apps/api/event";
import { confirm, open } from "@tauri-apps/plugin-dialog";
import {
  api,
  type Folder,
  type MissingFile,
  type Photo,
  type Playlist,
  type PlaylistItem,
  type ScanProgress,
  type Tag,
  type Filter,
  type Kind,
  type Sort,
} from "./api";
import { ContextMenu } from "./components/ContextMenu";
import { DataDialog } from "./components/DataDialog";
import { MissingFiles } from "./components/MissingFiles";
import { NameDialog } from "./components/NameDialog";
import { PhotoGrid } from "./components/PhotoGrid";
import { PlaylistPicker } from "./components/PlaylistPicker";
import { PlaylistView } from "./components/PlaylistView";
import { RenameDialog } from "./components/RenameDialog";
import { Sidebar } from "./components/Sidebar";
import { TagEditor } from "./components/TagEditor";
import { TagsPage } from "./components/TagsPage";
import { Viewer } from "./components/Viewer";
import {
  buildTree,
  countFiles,
  describeScan,
  hasChanges,
  flatten,
  folderName,
  parentPath,
  pathTo,
  plural,
  type FolderNode,
} from "./folders";
import { entryKey, folderKey, photoKey, toTargets, type Selection } from "./selection";

const REFRESH_MS = 1000;
const NOTHING: Selection = new Set();
const NO_FILTER: Filter = { tagIds: [], matchAll: true, kind: "all" };
const KINDS: Record<Kind, string> = {
  all: "Photos and videos",
  photos: "Photos only",
  videos: "Videos only",
};
const SORT_KEY = "sort";
const SORTS: Record<Sort, string> = {
  name: "Name, A to Z",
  nameDescending: "Name, Z to A",
  newest: "Newest first",
  oldest: "Oldest first",
};

function savedSort(): Sort {
  const saved = localStorage.getItem(SORT_KEY);
  return saved && saved in SORTS ? (saved as Sort) : "name";
}

export default function App() {
  const [folders, setFolders] = useState<Folder[] | null>(null);
  // Remembers which view these are for, so a newly opened folder never shows old ones.
  const [loaded, setLoaded] = useState<{ view: string; photos: Photo[] } | null>(null);
  const [tags, setTags] = useState<Tag[]>([]);
  /** The open folder. */
  const [selected, setSelected] = useState<number | null>(null);
  const [filter, setFilter] = useState<Filter>(NO_FILTER);
  const [sort, setSort] = useState<Sort>(savedSort);
  /** Keys of what stays listed for now, though its new tags may not match the filter. */
  const [keep, setKeep] = useState<string[]>([]);
  const [selection, setSelection] = useState<Selection>(NOTHING);
  /** Keys of what the tag editor is open for. */
  const [tagging, setTagging] = useState<string[] | null>(null);
  /** What the rename window is open for. */
  const [renaming, setRenaming] = useState<{ photos: Photo[]; skipped: number } | null>(null);
  /** The rename that the status bar offers to undo. */
  const [undoable, setUndoable] = useState<number | null>(null);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  /** The open playlist, which is shown instead of a folder. */
  const [playlistId, setPlaylistId] = useState<number | null>(null);
  const [playlistItems, setPlaylistItems] = useState<{ of: number; items: PlaylistItem[] } | null>(
    null,
  );
  const [missingCount, setMissingCount] = useState(0);
  /** The page that is shown instead of a folder. */
  const [page, setPage] = useState<"missing" | "tags" | null>(null);
  const showsMissing = page === "missing";
  const [missingFiles, setMissingFiles] = useState<MissingFile[] | null>(null);
  /** What to choose a playlist for. */
  const [adding, setAdding] = useState<Photo[] | null>(null);
  /** The playlist to name, or null for a new one, or the tag to name. */
  const [naming, setNaming] = useState<{ playlist: Playlist | null } | { tag: Tag } | null>(null);
  /** Whether the window about the data location is open. */
  const [locating, setLocating] = useState(false);
  /** What a right-click offers, and where. */
  const [menu, setMenu] = useState<Omit<ComponentProps<typeof ContextMenu>, "onClose"> | null>(
    null,
  );
  const [viewing, setViewing] = useState<Photo | null>(null);
  /** How the playlist was started. */
  const [playing, setPlaying] = useState({ shuffled: false, skip: false });
  /** What to tell in the viewer. */
  const [viewerNotice, setViewerNotice] = useState<string | null>(null);
  const [lastViewed, setLastViewed] = useState<Photo | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<ScanProgress | null>(null);
  /** Folders to scan by itself, or null until the ones in the library are known. */
  const [outdated, setOutdated] = useState<number[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Bumped whenever the library changed, to load it again.
  const [version, setVersion] = useState(0);
  /** When the last load ended. Infinity while a refresh is under way. */
  const lastRefresh = useRef(0);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  const filtering = filter.tagIds.length > 0;
  const view = JSON.stringify([selected, filter, sort]);

  useEffect(() => {
    let stale = false;
    const query = { folderId: selected, filter, sort, keep: toTargets(keep).photoIds };
    Promise.all([
      api.listFolders(filter),
      api.listPhotos(query),
      api.listTags(selected),
      api.listPlaylists(),
      playlistId === null ? null : api.playlistItems(playlistId),
      api.countMissing(),
      showsMissing ? api.missingFiles() : null,
    ])
      .then(([folders, photos, tags, playlists, items, missingCount, missingFiles]) => {
        if (stale) return;
        setFolders(folders);
        // Things may have changed while pixtag was closed.
        setOutdated((ids) => ids ?? folders.filter((f) => f.isRoot).map((f) => f.id));
        // Its folder may be gone, or no longer have anything in it.
        if (selected !== null && !folders.some((folder) => folder.id === selected)) {
          setSelected(folders.find((folder) => folder.isRoot)?.id ?? null);
        }
        setTags(tags);
        setPlaylists(playlists);
        setMissingCount(missingCount);
        setMissingFiles(missingFiles);
        setPlaylistItems(items && { of: playlistId!, items });
        setLoaded({ view, photos });
        // A tag is deleted once nothing has it, which must not leave a filter behind.
        const tagIds = filter.tagIds.filter((id) => tags.some((tag) => tag.id === id));
        if (keep.length === 0 && tagIds.length < filter.tagIds.length) {
          setFilter({ ...filter, tagIds });
        }
      })
      .catch((e) => !stale && setError(String(e)))
      .finally(() => {
        lastRefresh.current = Date.now();
      });
    return () => {
      stale = true;
    };
  }, [selected, filter, sort, keep, view, playlistId, showsMissing, version]);

  useEffect(() => {
    const stop = listen<ScanProgress>("scan-progress", ({ payload }) => {
      setProgress(payload);
      // Let photos appear while the scan runs, without reloading constantly.
      if (payload.stage === "thumbnails" && Date.now() - lastRefresh.current > REFRESH_MS) {
        lastRefresh.current = Infinity;
        refresh();
      }
    });
    return () => void stop.then((unlisten) => unlisten());
  }, [refresh]);

  useEffect(() => {
    const stop = listen<number[]>("folders-changed", ({ payload }) =>
      setOutdated((ids) => [...new Set([...(ids ?? []), ...payload])]),
    );
    return () => void stop.then((unlisten) => unlisten());
  }, []);

  /** Catches up with changes on disk, only speaking up if there were any. */
  const catchUp = useEffectEvent(async (ids: number[]) => {
    setOutdated([]);
    setBusy(true);
    for (const id of ids) {
      try {
        const summary = await api.scanFolder(id, false);
        if (!hasChanges(summary)) continue;
        setError(null);
        setUndoable(null);
        setNotice(describeScan(summary));
        refresh();
      } catch {
        // Its drive may not be connected. Rescanning says what is wrong.
      }
    }
    setBusy(false);
    setProgress(null);
  });
  const waiting = busy || locating || renaming !== null;
  useEffect(() => {
    if (outdated && outdated.length > 0 && !waiting) void catchUp(outdated);
  }, [outdated, waiting]);

  /** Runs one library change at a time, reporting failures in the status bar. */
  async function run(work: () => Promise<string | null>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    setUndoable(null);
    try {
      setNotice(await work());
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
      setProgress(null);
      refresh();
    }
  }

  const openFolder = (id: number | null) => {
    setPlaylistId(null);
    setPage(null);
    setSelected(id);
    setSelection(NOTHING);
    setKeep([]);
  };

  const openPlaylist = (id: number) => {
    setPlaylistId(id);
    setPage(null);
    setLastViewed(null);
    setSelection(NOTHING);
    setKeep([]);
  };

  const openPage = (page: "missing" | "tags") => {
    setPlaylistId(null);
    setPage(page);
    setSelection(NOTHING);
    setKeep([]);
  };

  const changeFilter = (next: Filter) => {
    setPlaylistId(null);
    setPage(null);
    setFilter(next);
    setSelection(NOTHING);
    setKeep([]);
  };

  const changeSort = (next: Sort) => {
    setSort(next);
    localStorage.setItem(SORT_KEY, next);
  };

  /** Opens a folder to see everything in it, even if only the folder is tagged. */
  const browse = (id: number) => {
    openFolder(id);
    changeFilter({ ...filter, tagIds: [] });
  };

  const scan = async (id: number) => describeScan(await api.scanFolder(id, true));

  const addFolder = () =>
    run(async () => {
      const path = await open({ directory: true, title: "Add a folder of photos or videos" });
      if (!path) return null;
      const id = await api.addFolder(path);
      openFolder(id);
      changeFilter(NO_FILTER);
      return scan(id);
    });

  const removeFolder = (folder: FolderNode) =>
    run(async () => {
      const agreed = await confirm(
        `Remove "${folder.name}" from pixtag?\n\nYour files stay where they are. Thumbnails and tags are kept, in case you add it again.`,
        { title: "Remove folder", kind: "warning", okLabel: "Remove" },
      );
      if (!agreed) return null;
      await api.removeFolder(folder.id);
      openFolder(null);
      return `Removed ${folder.name}. Its files were not touched.`;
    });

  const tree = useMemo(() => buildTree(folders ?? [], filter), [folders, filter]);
  const trail = useMemo(() => pathTo(tree, selected), [tree, selected]);
  const photos = loaded?.view === view ? loaded.photos : null;
  const subfolders = useMemo(() => {
    const inside = trail.at(-1)?.children;
    const shown = filtering
      ? flatten(inside ?? tree).filter((f) => f.isMatch || keep.includes(folderKey(f.id)))
      : (inside ?? []);
    return sort === "nameDescending" ? [...shown].reverse() : shown;
  }, [tree, trail, filtering, keep, sort]);

  const playlist = playlists.find(({ id }) => id === playlistId);
  const items = playlistItems?.of === playlistId ? playlistItems.items : null;
  /** What the viewer steps through. */
  const listed = playlistId === null ? photos : items;
  // Looked up each time, because a running scan can change the list.
  const viewed = viewing && listed?.find((photo) => entryKey(photo) === entryKey(viewing));

  const play = (item: PlaylistItem | null, shuffled: boolean) => {
    if (!items || items.length === 0) return;
    setPlaying({ shuffled, skip: item === null });
    setViewing(item ?? items[shuffled ? Math.floor(Math.random() * items.length) : 0]);
  };

  /** Changes a playlist or tag, without waiting for a scan. */
  async function change(work: () => Promise<string | null>) {
    setError(null);
    setUndoable(null);
    try {
      setNotice(await work());
    } catch (e) {
      setError(String(e));
    }
    refresh();
  }

  const deletePlaylist = ({ id, name }: Playlist) =>
    change(async () => {
      const agreed = await confirm(
        `Delete the playlist "${name}"?\n\nIts files stay where they are.`,
        { title: "Delete playlist", kind: "warning", okLabel: "Delete" },
      );
      if (!agreed) return null;
      await api.deletePlaylist(id);
      setPlaylistId(null);
      return `Deleted ${name}. Its files were not touched.`;
    });

  const deleteTag = ({ id, name, uses }: Tag) =>
    change(async () => {
      const where =
        uses > 0
          ? `${plural(uses, "item")} will lose it.`
          : "Nothing in your folders has it now, but missing files or removed folders may.";
      const agreed = await confirm(
        `Delete the tag "${name}"?\n\n${where} No files are changed. This cannot be undone.`,
        { title: "Delete tag", kind: "warning", okLabel: "Delete" },
      );
      if (!agreed) return null;
      await api.deleteTag(id);
      return `Deleted the tag ${name}.`;
    });

  /** Renames a tag, or merges it into the one that has this name. Returns whether it did. */
  async function renameTag(tag: Tag, text: string): Promise<boolean> {
    const name = text.split(/\s+/).filter(Boolean).join(" ");
    const lower = name.toLowerCase();
    const other = tags.find(({ id, name }) => id !== tag.id && name.toLowerCase() === lower);
    if (other) {
      const agreed = await confirm(
        `You already have a tag called "${other.name}".\n\nMerge "${tag.name}" into it? Everything tagged "${tag.name}" is then tagged "${other.name}". This cannot be undone.`,
        { title: "Merge tags", kind: "warning", okLabel: "Merge" },
      );
      if (!agreed) return false;
      await api.mergeTags(tag.id, other.id);
      if (filter.tagIds.includes(tag.id)) {
        const tagIds = filter.tagIds.map((id) => (id === tag.id ? other.id : id));
        setFilter({ ...filter, tagIds: [...new Set(tagIds)] });
      }
    } else {
      await api.renameTag(tag.id, name);
    }
    setError(null);
    setUndoable(null);
    setNotice(
      other ? `Merged ${tag.name} into ${other.name}.` : `Renamed the tag ${tag.name} to ${name}.`,
    );
    return true;
  }

  const forgetMissing = (files: MissingFile[]) =>
    run(async () => {
      const what = files.length === 1 ? `"${files[0].name}"` : countFiles(files);
      const agreed = await confirm(
        `Forget ${what}?\n\nTheir tags and places in playlists are deleted. This cannot be undone.`,
        { title: "Forget missing files", kind: "warning", okLabel: "Forget" },
      );
      if (!agreed) return null;
      const { forgotten, kept } = await api.forgetMissing(files.map((file) => file.id));
      return (
        `${plural(forgotten, "missing file")} forgotten.` +
        (kept > 0 ? ` ${kept.toLocaleString()} left alone: back again, or not reachable.` : "")
      );
    });

  /** The photos and videos among these tiles, in the order shown. */
  const filesIn = (keys: Iterable<string>) => {
    const wanted = new Set(keys);
    return (photos ?? []).filter((photo) => wanted.has(photoKey(photo.id)));
  };

  const tagNamesById = useMemo(() => new Map(tags.map((tag) => [tag.id, tag.name])), [tags]);
  // In the order of `tags`, which is alphabetical.
  const tagNames = (ids: number[]) =>
    ids.length === 0 ? [] : [...tagNamesById].filter(([id]) => ids.includes(id)).map(([, n]) => n);

  // A scan or another folder can take away what was selected.
  const present = useMemo(() => {
    const keys = subfolders.map((folder) => folderKey(folder.id));
    return new Set([...keys, ...(photos ?? []).map((photo) => photoKey(photo.id))]);
  }, [subfolders, photos]);
  const chosen = useMemo(
    () => (selection.size === 0 ? NOTHING : new Set([...selection].filter((k) => present.has(k)))),
    [selection, present],
  );

  const folder = trail.at(-1);
  /** Renames the selected photos, or all of them. Only those directly in the open folder. */
  const startRename = () => {
    if (!folder || !photos || busy) return;
    const wanted = photos.filter((p) => chosen.size === 0 || chosen.has(photoKey(p.id)));
    const direct = wanted.filter((p) => parentPath(p.path) === folder.path);
    if (direct.length > 0) {
      setRenaming({ photos: direct, skipped: wanted.length - direct.length });
    } else if (wanted.length > 0) {
      setNotice(
        `Those files are in subfolders of ${folder.name}. Open their folder to rename them.`,
      );
      setUndoable(null);
    }
  };

  const undoRename = (batch: number) =>
    run(async () => `${plural(await api.undoRename(batch), "file")} renamed back.`);

  /** Tags one tile, or the whole selection when the tile is part of it. */
  const targetsOf = (key: string) => (chosen.has(key) ? [...chosen] : [key]);
  /** Folders have nothing to offer but tags. */
  const openMenu = (key: string, x: number, y: number) => {
    const targets = targetsOf(key);
    const files = filesIn(targets);
    if (files.length === 0) return setTagging(targets);
    const items = [
      { label: "Edit tags", hint: "T", run: () => setTagging(targets) },
      { label: "Add to playlist", hint: "A", run: () => setAdding(files) },
    ];
    setMenu({ x, y, items });
  };
  const openTagMenu = (tag: Tag, x: number, y: number) => {
    const items = [
      { label: "Rename or merge", run: () => setNaming({ tag }) },
      { label: "Delete", run: () => void deleteTag(tag) },
    ];
    setMenu({ x, y, items });
  };
  const chosenFiles = filesIn(chosen);

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (editor || renaming || adding || naming || menu || viewed || locating) return;
    if (event.altKey) return;
    // These pages have their own buttons for everything.
    if (playlistId !== null || page) return;
    const key = event.key.toLowerCase();
    const ctrl = event.ctrlKey || event.metaKey;
    const tile = document.activeElement?.closest<HTMLElement>("[data-key]")?.dataset.key;
    if (ctrl && key === "a" && photos) {
      setSelection(new Set(photos.map((photo) => photoKey(photo.id))));
    } else if (!ctrl && key === "escape" && chosen.size > 0) {
      setSelection(NOTHING);
    } else if (!ctrl && key === "f2") {
      startRename();
    } else if (!ctrl && key === "a") {
      const files = chosen.size > 0 ? chosenFiles : tile ? filesIn([tile]) : [];
      if (files.length === 0) return;
      setAdding(files);
    } else if (!ctrl && key === "t") {
      if (chosen.size > 0) setTagging([...chosen]);
      else if (tile) setTagging([tile]);
      else return;
    } else {
      return;
    }
    event.preventDefault();
  });
  useEffect(() => {
    const key = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  const editor = tagging && describeTargets(tagging, folders ?? [], listed ?? []);
  const folderTags = tagNames(trail.at(-1)?.tagIds ?? []);
  const filterText = tagNames(filter.tagIds).join(filter.matchAll ? " and " : " or ");

  const renameButton = folder && photos && photos.length > 0 && (
    <button title="Rename files in this folder (F2)" disabled={busy} onClick={startRename}>
      Rename
    </button>
  );

  return (
    <>
      <div className="app" inert={Boolean(viewed)}>
        <Sidebar
          tree={tree}
          selected={selected}
          busy={busy}
          onSelect={openFolder}
          onAdd={addFolder}
          onRescan={(id) => run(() => scan(id))}
          onRemove={removeFolder}
          onTag={(id) => setTagging([folderKey(id)])}
          tags={tags}
          filter={filter}
          onFilter={changeFilter}
          playlists={playlists}
          playlist={playlistId}
          onPlaylist={openPlaylist}
          onNewPlaylist={() => setNaming({ playlist: null })}
          missing={missingCount}
          page={page}
          onMissing={() => openPage("missing")}
          onManageTags={() => openPage("tags")}
          onTagMenu={openTagMenu}
          onData={() => setLocating(true)}
        />
        <main>
          {showsMissing ? (
            missingFiles ? (
              <MissingFiles
                files={missingFiles}
                busy={busy}
                tagNames={tagNames}
                onForget={forgetMissing}
              />
            ) : (
              <div className="empty" />
            )
          ) : page === "tags" ? (
            <TagsPage tags={tags} onRename={(tag) => setNaming({ tag })} onDelete={deleteTag} />
          ) : playlistId !== null ? (
            playlist && items ? (
              <PlaylistView
                key={playlistId}
                playlist={playlist}
                items={items}
                onPlay={play}
                onReorder={(order) =>
                  change(async () => {
                    await api.reorderPlaylist(
                      playlistId,
                      order.map((item) => item.itemId),
                    );
                    return null;
                  })
                }
                onRemove={(item) =>
                  change(async () => {
                    await api.removeFromPlaylist(item.itemId);
                    return `Removed ${item.name} from ${playlist.name}.`;
                  })
                }
                onRename={() => setNaming({ playlist })}
                onDelete={() => deletePlaylist(playlist)}
                reveal={lastViewed?.itemId ?? null}
              />
            ) : (
              <div className="empty" />
            )
          ) : (
            <>
              <header>
                {trail.slice(0, -1).map((folder) => (
                  <span className="crumb" key={folder.id}>
                    <button onClick={() => openFolder(folder.id)}>{folder.name}</button>
                    <span aria-hidden="true">›</span>
                  </span>
                ))}
                <h1>{trail.at(-1)?.name ?? "All photos and videos"}</h1>
                {photos && (
                  <span className="summary">
                    {subfolders.length > 0 && `${plural(subfolders.length, "folder")}, `}
                    {countFiles(photos)}
                    {filtering && ` tagged ${filterText}`}
                  </span>
                )}
                {!filtering && folderTags.length > 0 && (
                  <span className="header-tags" title={folderTags.join(", ")}>
                    {folderTags.join(", ")}
                  </span>
                )}
                <span className="header-actions">
                  {chosen.size > 0 ? (
                    <>
                      <span>{chosen.size.toLocaleString()} selected</span>
                      <button title="Tag the selection (T)" onClick={() => setTagging([...chosen])}>
                        Edit tags
                      </button>
                      {chosenFiles.length > 0 && (
                        <button
                          title="Add the selected photos and videos to a playlist (A)"
                          onClick={() => setAdding(chosenFiles)}
                        >
                          Add to playlist
                        </button>
                      )}
                      {renameButton}
                      <button
                        title="Clear the selection (Esc)"
                        onClick={() => setSelection(NOTHING)}
                      >
                        Clear
                      </button>
                    </>
                  ) : filtering ? (
                    <button onClick={() => changeFilter({ ...filter, tagIds: [] })}>
                      Clear filter
                    </button>
                  ) : (
                    selected !== null && (
                      <>
                        <button onClick={() => setTagging([folderKey(selected)])}>
                          Tag this folder
                        </button>
                        {renameButton}
                      </>
                    )
                  )}
                  <select
                    aria-label="Show"
                    value={filter.kind}
                    onChange={(event) =>
                      changeFilter({ ...filter, kind: event.target.value as Kind })
                    }
                  >
                    {Object.entries(KINDS).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Sort by"
                    value={sort}
                    onChange={(event) => changeSort(event.target.value as Sort)}
                  >
                    {Object.entries(SORTS).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </span>
              </header>
              {photos && subfolders.length + photos.length > 0 ? (
                <PhotoGrid
                  key={view}
                  folders={subfolders}
                  photos={photos}
                  selection={chosen}
                  tagNames={tagNames}
                  onSelect={setSelection}
                  onMenu={openMenu}
                  onOpenFolder={filtering ? browse : openFolder}
                  onOpenPhoto={setViewing}
                  reveal={lastViewed}
                />
              ) : (
                folders && (
                  <div className="empty">
                    {folders.length === 0 ? (
                      <>
                        <p>
                          Add a folder to see its photos and videos here. Nothing is moved or
                          copied.
                        </p>
                        <button className="primary" disabled={busy} onClick={addFolder}>
                          Add folder
                        </button>
                      </>
                    ) : filtering ? (
                      photos && <p>Nothing in here is tagged {filterText}.</p>
                    ) : (
                      !busy &&
                      photos && (
                        <p>
                          {filter.kind === "all"
                            ? "No photos or videos that pixtag knows in here."
                            : `No ${filter.kind} in here.`}
                        </p>
                      )
                    )}
                  </div>
                )
              )}
            </>
          )}
          <Status busy={busy} progress={progress} notice={notice} error={error}>
            {undoable !== null && <button onClick={() => undoRename(undoable)}>Undo</button>}
          </Status>
        </main>
      </div>
      {listed && viewed && (
        <Viewer
          listed={listed}
          photo={viewed}
          playlist={playlist ? { name: playlist.name, ...playing } : null}
          notice={viewerNotice}
          tags={tagNames(viewed.tagIds)}
          paused={editor !== null || adding !== null}
          onTag={() => setTagging([photoKey(viewed.id)])}
          onAdd={() => setAdding([viewed])}
          onShow={(photo) => {
            setViewing(photo);
            setViewerNotice(null);
          }}
          onClose={() => {
            setLastViewed(viewing);
            setViewing(null);
            setViewerNotice(null);
            setKeep([]);
          }}
        />
      )}
      {editor && (
        <TagEditor
          {...editor}
          tags={tags}
          dark={Boolean(viewed)}
          onChanged={() => {
            if (filtering) setKeep([...new Set([...keep, ...tagging!])]);
            refresh();
          }}
          onClose={() => {
            setTagging(null);
            if (!viewed) setKeep([]);
          }}
        />
      )}
      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
      {adding && (
        <PlaylistPicker
          files={adding}
          playlists={playlists}
          dark={Boolean(viewed)}
          onAdded={(name) => {
            const text = `Added ${countFiles(adding)} to ${name}.`;
            setAdding(null);
            setSelection(NOTHING);
            setError(null);
            setUndoable(null);
            if (viewed) setViewerNotice(text);
            else setNotice(text);
            refresh();
          }}
          onClose={() => setAdding(null)}
        />
      )}
      {naming && "tag" in naming && (
        <NameDialog
          title={`Rename the tag ${naming.tag.name}`}
          name={naming.tag.name}
          maxLength={60}
          action="Rename"
          onSave={async (name) => {
            if (!(await renameTag(naming.tag, name))) return;
            setNaming(null);
            refresh();
          }}
          onClose={() => setNaming(null)}
        />
      )}
      {naming && "playlist" in naming && (
        <NameDialog
          title={naming.playlist ? `Rename ${naming.playlist.name}` : "New playlist"}
          name={naming.playlist?.name ?? ""}
          maxLength={80}
          action={naming.playlist ? "Rename" : "Create"}
          onSave={async (name) => {
            if (naming.playlist) await api.renamePlaylist(naming.playlist.id, name);
            else openPlaylist(await api.createPlaylist(name));
            setNaming(null);
            refresh();
          }}
          onClose={() => setNaming(null)}
        />
      )}
      {locating && <DataDialog progress={progress} onClose={() => setLocating(false)} />}
      {renaming && folder && (
        <RenameDialog
          {...renaming}
          folder={folder}
          onRename={async (renames) => {
            const { batch, count } = await api.renamePhotos(renames);
            setRenaming(null);
            setSelection(NOTHING);
            setError(null);
            setNotice(`Renamed ${plural(count, "file")}.`);
            setUndoable(batch);
            refresh();
          }}
          onUndo={({ batch }) => {
            setRenaming(null);
            void undoRename(batch);
          }}
          onClose={() => setRenaming(null)}
        />
      )}
    </>
  );
}

/** Describes what is being tagged, or returns null once all of it is gone. */
function describeTargets(keys: string[], allFolders: Folder[], allPhotos: Photo[]) {
  const wanted = toTargets(keys);
  const photoIds = new Set(wanted.photoIds);
  // Deleting each id found leaves out repeats of the same file in a playlist.
  const photos = allPhotos.filter((photo) => photoIds.delete(photo.id));
  const folders = allFolders.filter((folder) => wanted.folderIds.includes(folder.id));
  const items = [...folders, ...photos];
  if (items.length === 0) return null;
  const parts = [
    folders.length && plural(folders.length, "folder"),
    photos.length && countFiles(photos),
  ];
  return {
    title: items.length === 1 ? folderName(items[0].path) : parts.filter(Boolean).join(" and "),
    targets: { photoIds: photos.map((p) => p.id), folderIds: folders.map((f) => f.id) },
    current: items.map((item) => item.tagIds),
  };
}

interface StatusProps {
  busy: boolean;
  progress: ScanProgress | null;
  notice: string | null;
  error: string | null;
  /** Actions to offer along with the notice. */
  children: ReactNode;
}

function Status({ busy, progress, notice, error, children }: StatusProps) {
  if (error) {
    return (
      <footer className="status error" role="alert">
        {error}
      </footer>
    );
  }
  if (busy && progress) {
    const label = progress.stage === "reading" ? "Reading files" : "Making thumbnails";
    return (
      <footer className="status">
        <span>
          {label}: {progress.done.toLocaleString()} of {progress.total.toLocaleString()}
        </span>
        <progress value={progress.done} max={progress.total} aria-label={label} />
      </footer>
    );
  }
  return notice ? (
    <footer className="status" role="status">
      {notice}
      {children}
    </footer>
  ) : null;
}
