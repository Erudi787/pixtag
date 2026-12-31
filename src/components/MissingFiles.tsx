import { useRef, type ReactNode } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { MissingFile } from "../api";
import { countFiles, parentPath } from "../folders";

const ROW = 60;

interface Props {
  back: ReactNode;
  files: MissingFile[];
  busy: boolean;
  /** Names of the given tags. */
  tagNames: (ids: number[]) => string[];
  onForget: (files: MissingFile[]) => void;
}

/** Lists files that are gone from the library's folders, to give up on them. */
export function MissingFiles({ back, files, busy, tagNames, onForget }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: files.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW,
    overscan: 5,
    getItemKey: (index) => files[index].id,
  });

  return (
    <div className="page">
      <header>
        {back}
        <h1>Missing files</h1>
        <span className="summary">{countFiles(files)}</span>
        <span className="header-actions">
          <button disabled={busy || files.length === 0} onClick={() => onForget(files)}>
            Forget all
          </button>
        </span>
      </header>
      <p className="page-note">
        These were in your folders before, but are not there now. If you moved them, add the folder
        they are in, and pixtag recognizes them with their tags. If they are gone for good, forget
        them to clear their tags and places in playlists.
      </p>
      {files.length > 0 ? (
        <div className="rows" ref={scroller} tabIndex={0} aria-label="Missing files">
          <ul style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map(({ key, index, start }) => {
              const file = files[index];
              const uses = [
                tagNames(file.tagIds).join(", "),
                file.inPlaylist && "in a playlist",
              ].filter(Boolean);
              return (
                <li key={key} style={{ height: ROW, transform: `translateY(${start}px)` }}>
                  {file.thumb ? (
                    <img src={convertFileSrc(file.thumb)} alt="" draggable={false} />
                  ) : (
                    <span className="no-image" />
                  )}
                  <span className="play-name" title={file.path}>
                    <span>{file.name}</span>
                    <span>{parentPath(file.path)}</span>
                  </span>
                  <span className="uses" title={uses.join("; ")}>
                    {uses.join("; ")}
                  </span>
                  <button
                    disabled={busy}
                    aria-label={`Forget ${file.name}`}
                    onClick={() => onForget([file])}
                  >
                    Forget
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : (
        <div className="empty">
          <p>Nothing is missing.</p>
        </div>
      )}
    </div>
  );
}
