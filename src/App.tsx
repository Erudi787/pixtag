import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { confirm, open } from "@tauri-apps/plugin-dialog";
import { api, type Folder, type Photo, type ScanProgress } from "./api";
import { PhotoGrid } from "./components/PhotoGrid";
import { Sidebar } from "./components/Sidebar";
import { Viewer } from "./components/Viewer";
import { buildTree, describeScan, pathTo, plural, type FolderNode } from "./folders";

const REFRESH_MS = 1000;

export default function App() {
  const [folders, setFolders] = useState<Folder[] | null>(null);
  // Remembers whose photos these are, so a newly opened folder never shows old ones.
  const [loaded, setLoaded] = useState<{ folderId: number | null; photos: Photo[] } | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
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
    Promise.all([api.listFolders(), api.listPhotos(selected)])
      .then(([folders, photos]) => {
        if (stale) return;
        setFolders(folders);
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

  const scan = async (id: number) => describeScan(await api.scanFolder(id));

  const addFolder = () =>
    run(async () => {
      const path = await open({ directory: true, title: "Add a folder of photos" });
      if (!path) return null;
      const id = await api.addFolder(path);
      setSelected(id);
      return scan(id);
    });

  const removeFolder = (folder: FolderNode) =>
    run(async () => {
      const agreed = await confirm(
        `Remove "${folder.name}" from pixtag?\n\nYour photo files stay where they are. Thumbnails are kept, so adding it again is quick.`,
        { title: "Remove folder", kind: "warning", okLabel: "Remove" },
      );
      if (!agreed) return null;
      await api.removeFolder(folder.id);
      setSelected(null);
      return `Removed ${folder.name}. Its photo files were not touched.`;
    });

  const tree = useMemo(() => buildTree(folders ?? []), [folders]);
  const trail = useMemo(() => pathTo(tree, selected), [tree, selected]);
  const subfolders = trail.at(-1)?.children ?? [];
  const photos = loaded?.folderId === selected ? loaded.photos : null;

  // Looked up each time, because a running scan can change the list.
  const viewIndex = (viewing && photos?.findIndex((photo) => photo.id === viewing.id)) ?? -1;

  return (
    <>
      <div className="app" inert={viewIndex >= 0}>
        <Sidebar
          tree={tree}
          selected={selected}
          busy={busy}
          onSelect={setSelected}
          onAdd={addFolder}
          onRescan={(id) => run(() => scan(id))}
          onRemove={removeFolder}
        />
        <main>
          <header>
            {trail.slice(0, -1).map((folder) => (
              <span className="crumb" key={folder.id}>
                <button onClick={() => setSelected(folder.id)}>{folder.name}</button>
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
          </header>
          {photos && subfolders.length + photos.length > 0 ? (
            <PhotoGrid
              key={selected ?? "all"}
              folders={subfolders}
              photos={photos}
              onOpenFolder={setSelected}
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
          onShow={setViewing}
          onClose={() => {
            setLastViewed(viewing);
            setViewing(null);
          }}
        />
      )}
    </>
  );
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
