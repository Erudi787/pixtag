import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { listen } from "@tauri-apps/api/event";
import { confirm, open } from "@tauri-apps/plugin-dialog";
import {
  api,
  type Folder,
  type Photo,
  type ScanProgress,
  type Tag,
  type Filter,
  type Kind,
  type Sort,
} from "./api";
import { PhotoGrid } from "./components/PhotoGrid";
import { RenameDialog } from "./components/RenameDialog";
import { Sidebar } from "./components/Sidebar";
import { TagEditor } from "./components/TagEditor";
import { Viewer } from "./components/Viewer";
import {
  buildTree,
  countFiles,
  describeScan,
  flatten,
  folderName,
  parentPath,
  pathTo,
  plural,
  type FolderNode,
} from "./folders";
import { folderKey, photoKey, toTargets, type Selection } from "./selection";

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
  const [viewing, setViewing] = useState<Photo | null>(null);
  const [lastViewed, setLastViewed] = useState<Photo | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<ScanProgress | null>(null);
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
    Promise.all([api.listFolders(filter), api.listPhotos(query), api.listTags()])
      .then(([folders, photos, tags]) => {
        if (stale) return;
        setFolders(folders);
        setTags(tags);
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
  }, [selected, filter, sort, keep, view, version]);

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
    setSelected(id);
    setSelection(NOTHING);
    setKeep([]);
  };

  const changeFilter = (next: Filter) => {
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

  const scan = async (id: number) => describeScan(await api.scanFolder(id));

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

  // Looked up each time, because a running scan can change the list.
  const viewIndex = (viewing && photos?.findIndex((photo) => photo.id === viewing.id)) ?? -1;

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
  const tag = (key: string) => setTagging(chosen.has(key) ? [...chosen] : [key]);

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (editor || renaming || viewIndex >= 0 || event.altKey) return;
    const key = event.key.toLowerCase();
    const ctrl = event.ctrlKey || event.metaKey;
    if (ctrl && key === "a" && photos) {
      setSelection(new Set(photos.map((photo) => photoKey(photo.id))));
    } else if (!ctrl && key === "escape" && chosen.size > 0) {
      setSelection(NOTHING);
    } else if (!ctrl && key === "f2") {
      startRename();
    } else if (!ctrl && key === "t") {
      const tile = document.activeElement?.closest<HTMLElement>("[data-key]")?.dataset.key;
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

  const editor = tagging && describeTargets(tagging, folders ?? [], photos ?? []);
  const folderTags = tagNames(trail.at(-1)?.tagIds ?? []);
  const filterText = tagNames(filter.tagIds).join(filter.matchAll ? " and " : " or ");

  const renameButton = folder && photos && photos.length > 0 && (
    <button title="Rename files in this folder (F2)" disabled={busy} onClick={startRename}>
      Rename
    </button>
  );

  return (
    <>
      <div className="app" inert={viewIndex >= 0}>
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
        />
        <main>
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
                  {renameButton}
                  <button title="Clear the selection (Esc)" onClick={() => setSelection(NOTHING)}>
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
                onChange={(event) => changeFilter({ ...filter, kind: event.target.value as Kind })}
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
              onTag={tag}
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
                      Add a folder to see its photos and videos here. Nothing is moved or copied.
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
          <Status busy={busy} progress={progress} notice={notice} error={error}>
            {undoable !== null && <button onClick={() => undoRename(undoable)}>Undo</button>}
          </Status>
        </main>
      </div>
      {photos && viewIndex >= 0 && (
        <Viewer
          photos={photos}
          index={viewIndex}
          tags={tagNames(photos[viewIndex].tagIds)}
          paused={editor !== null}
          onTag={() => setTagging([photoKey(photos[viewIndex].id)])}
          onShow={setViewing}
          onClose={() => {
            setLastViewed(viewing);
            setViewing(null);
            setKeep([]);
          }}
        />
      )}
      {editor && (
        <TagEditor
          {...editor}
          tags={tags}
          dark={viewIndex >= 0}
          onChanged={() => {
            if (filtering) setKeep([...new Set([...keep, ...tagging!])]);
            refresh();
          }}
          onClose={() => {
            setTagging(null);
            if (viewIndex < 0) setKeep([]);
          }}
        />
      )}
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
  const photos = allPhotos.filter((photo) => photoIds.has(photo.id));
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
