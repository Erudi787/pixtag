import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { confirm, open } from "@tauri-apps/plugin-dialog";
import { api, type Folder, type Photo, type ScanProgress, type Tag } from "./api";
import { PhotoGrid } from "./components/PhotoGrid";
import { Sidebar } from "./components/Sidebar";
import { TagEditor } from "./components/TagEditor";
import { Viewer } from "./components/Viewer";
import { buildTree, describeScan, folderName, pathTo, plural, type FolderNode } from "./folders";
import { folderKey, photoKey, toTargets, type Selection } from "./selection";

const REFRESH_MS = 1000;
const NOTHING: Selection = new Set();

export default function App() {
  const [folders, setFolders] = useState<Folder[] | null>(null);
  // Remembers whose photos these are, so a newly opened folder never shows old ones.
  const [loaded, setLoaded] = useState<{ folderId: number | null; photos: Photo[] } | null>(null);
  const [tags, setTags] = useState<Tag[]>([]);
  /** The open folder. */
  const [selected, setSelected] = useState<number | null>(null);
  const [selection, setSelection] = useState<Selection>(NOTHING);
  /** Keys of what the tag editor is open for. */
  const [tagging, setTagging] = useState<string[] | null>(null);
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

  useEffect(() => {
    let stale = false;
    Promise.all([api.listFolders(), api.listPhotos(selected), api.listTags()])
      .then(([folders, photos, tags]) => {
        if (stale) return;
        setFolders(folders);
        setTags(tags);
        setLoaded({ folderId: selected, photos });
      })
      .catch((e) => !stale && setError(String(e)))
      .finally(() => {
        lastRefresh.current = Date.now();
      });
    return () => {
      stale = true;
    };
  }, [selected, version]);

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
  };

  const scan = async (id: number) => describeScan(await api.scanFolder(id));

  const addFolder = () =>
    run(async () => {
      const path = await open({ directory: true, title: "Add a folder of photos" });
      if (!path) return null;
      const id = await api.addFolder(path);
      openFolder(id);
      return scan(id);
    });

  const removeFolder = (folder: FolderNode) =>
    run(async () => {
      const agreed = await confirm(
        `Remove "${folder.name}" from pixtag?\n\nYour photo files stay where they are. Thumbnails and tags are kept, in case you add it again.`,
        { title: "Remove folder", kind: "warning", okLabel: "Remove" },
      );
      if (!agreed) return null;
      await api.removeFolder(folder.id);
      openFolder(null);
      return `Removed ${folder.name}. Its photo files were not touched.`;
    });

  const tree = useMemo(() => buildTree(folders ?? []), [folders]);
  const trail = useMemo(() => pathTo(tree, selected), [tree, selected]);
  const subfolders = trail.at(-1)?.children ?? [];
  const photos = loaded?.folderId === selected ? loaded.photos : null;

  // Looked up each time, because a running scan can change the list.
  const viewIndex = (viewing && photos?.findIndex((photo) => photo.id === viewing.id)) ?? -1;

  const tagNamesById = useMemo(() => new Map(tags.map((tag) => [tag.id, tag.name])), [tags]);
  // In the order of `tags`, which is alphabetical.
  const tagNames = (ids: number[]) =>
    ids.length === 0 ? [] : [...tagNamesById].filter(([id]) => ids.includes(id)).map(([, n]) => n);

  // A scan or another folder can take away what was selected.
  const present = useMemo(() => {
    const items = new Map<string, { name: string; tagIds: number[] }>();
    for (const folder of trail.at(-1)?.children ?? tree) items.set(folderKey(folder.id), folder);
    for (const photo of photos ?? []) items.set(photoKey(photo.id), photo);
    return items;
  }, [tree, trail, photos]);
  const chosen = useMemo(
    () => (selection.size === 0 ? NOTHING : new Set([...selection].filter((k) => present.has(k)))),
    [selection, present],
  );

  /** Tags one tile, or the whole selection when the tile is part of it. */
  const tag = (key: string) => setTagging(chosen.has(key) ? [...chosen] : [key]);

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (editor || viewIndex >= 0 || event.altKey) return;
    const key = event.key.toLowerCase();
    const ctrl = event.ctrlKey || event.metaKey;
    if (ctrl && key === "a" && photos) {
      setSelection(new Set(photos.map((photo) => photoKey(photo.id))));
    } else if (!ctrl && key === "escape" && chosen.size > 0) {
      setSelection(NOTHING);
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
        />
        <main>
          <header>
            {trail.slice(0, -1).map((folder) => (
              <span className="crumb" key={folder.id}>
                <button onClick={() => openFolder(folder.id)}>{folder.name}</button>
                <span aria-hidden="true">›</span>
              </span>
            ))}
            <h1>{trail.at(-1)?.name ?? "All photos"}</h1>
            {photos && (
              <span className="summary">
                {subfolders.length > 0 && `${plural(subfolders.length, "folder")}, `}
                {plural(photos.length, "photo")}
              </span>
            )}
            {folderTags.length > 0 && (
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
                  <button title="Clear the selection (Esc)" onClick={() => setSelection(NOTHING)}>
                    Clear
                  </button>
                </>
              ) : (
                selected !== null && (
                  <button onClick={() => setTagging([folderKey(selected)])}>Tag this folder</button>
                )
              )}
            </span>
          </header>
          {photos && subfolders.length + photos.length > 0 ? (
            <PhotoGrid
              key={selected ?? "all"}
              folders={subfolders}
              photos={photos}
              selection={chosen}
              tagNames={tagNames}
              onSelect={setSelection}
              onTag={tag}
              onOpenFolder={openFolder}
              onOpenPhoto={setViewing}
              reveal={lastViewed}
            />
          ) : (
            folders && (
              <div className="empty">
                {folders.length === 0 ? (
                  <>
                    <p>Add a folder to see its photos here. Nothing is moved or copied.</p>
                    <button className="primary" disabled={busy} onClick={addFolder}>
                      Add folder
                    </button>
                  </>
                ) : (
                  !busy && photos && <p>No JPG, PNG, WebP, GIF or BMP photos in here.</p>
                )}
              </div>
            )
          )}
          <Status busy={busy} progress={progress} notice={notice} error={error} />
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
          }}
        />
      )}
      {editor && (
        <TagEditor
          {...editor}
          tags={tags}
          dark={viewIndex >= 0}
          onChanged={refresh}
          onClose={() => setTagging(null)}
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
    photos.length && plural(photos.length, "photo"),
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
}

function Status({ busy, progress, notice, error }: StatusProps) {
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
    </footer>
  ) : null;
}
