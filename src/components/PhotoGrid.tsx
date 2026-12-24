import { useEffect, useEffectEvent, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { Photo } from "../api";
import { plural, type FolderNode } from "../folders";

const MIN_TILE = 168;
const GAP = 12;
const PADDING = 16;
const CAPTION = 24;

interface Props {
  folders: FolderNode[];
  photos: Photo[];
  onOpenFolder: (id: number) => void;
  onOpenPhoto: (photo: Photo) => void;
  /** A photo to scroll to and focus, such as the last one viewed. */
  reveal: Photo | null;
}

/** Shows folders, then photos, rendering only the rows near the visible area. */
export function PhotoGrid({ folders, photos, onOpenFolder, onOpenPhoto, reveal }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const count = folders.length + photos.length;
  const tileAt = (index: number) => {
    const folder = folders[index];
    if (folder) return <FolderTile key={`f${folder.id}`} folder={folder} onOpen={onOpenFolder} />;
    const photo = photos[index - folders.length];
    return photo && <PhotoTile key={photo.id} photo={photo} onOpen={onOpenPhoto} />;
  };

  const inner = Math.max(width - PADDING * 2, 0);
  const columns = Math.max(1, Math.floor((inner + GAP) / (MIN_TILE + GAP)));
  const tile = (inner - GAP * (columns - 1)) / columns;
  const rowHeight = Math.max(tile, 1) + CAPTION + GAP;

  const virtualizer = useVirtualizer({
    count: width > 0 ? Math.ceil(count / columns) : 0,
    getScrollElement: () => scroller.current,
    estimateSize: () => rowHeight,
    overscan: 3,
    paddingStart: PADDING,
    paddingEnd: PADDING,
  });

  // Row heights are cached, so resizing the window has to clear them.
  useEffect(() => virtualizer.measure(), [virtualizer, rowHeight]);

  const revealPhoto = useEffectEvent((target: Photo) => {
    const index = photos.findIndex((photo) => photo.id === target.id);
    if (index < 0) return;
    virtualizer.scrollToIndex(Math.floor((folders.length + index) / columns));
    // The row may only be rendered once the scrolling has happened.
    const timer = setTimeout(() => {
      const tile = scroller.current?.querySelector<HTMLElement>(`[data-photo="${target.id}"]`);
      tile?.focus({ preventScroll: true });
    }, 50);
    return () => clearTimeout(timer);
  });
  useEffect(() => (reveal ? revealPhoto(reveal) : undefined), [reveal]);

  return (
    <div className="grid" ref={scroller} tabIndex={0} aria-label="Photos">
      <div role="list" style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
        {virtualizer.getVirtualItems().map((row) => (
          <div
            key={row.key}
            role="presentation"
            className="grid-row"
            style={{
              transform: `translateY(${row.start}px)`,
              gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
              gap: GAP,
              padding: `0 ${PADDING}px`,
            }}
          >
            {Array.from({ length: columns }, (_, column) => tileAt(row.index * columns + column))}
          </div>
        ))}
      </div>
    </div>
  );
}

function FolderTile({ folder, onOpen }: { folder: FolderNode; onOpen: (id: number) => void }) {
  return (
    <div role="listitem">
      <button
        className="folder-tile"
        title={folder.path}
        aria-label={`Open ${folder.name}, ${plural(folder.total, "photo")}`}
        onClick={() => onOpen(folder.id)}
      >
        <span className="folder-cover">
          {folder.cover && (
            <img src={convertFileSrc(folder.cover)} alt="" decoding="async" draggable={false} />
          )}
        </span>
        <span className="folder-caption">
          <span>{folder.name}</span>
          <span>{folder.total.toLocaleString()}</span>
        </span>
      </button>
    </div>
  );
}

function PhotoTile({ photo, onOpen }: { photo: Photo; onOpen: (photo: Photo) => void }) {
  return (
    <div role="listitem">
      <button
        className="photo-tile"
        data-photo={photo.id}
        title={photo.path}
        onClick={() => onOpen(photo)}
      >
        {photo.thumb ? (
          <img src={convertFileSrc(photo.thumb)} alt="" decoding="async" draggable={false} />
        ) : (
          <span className="no-thumb" title={photo.thumbError ?? undefined}>
            {photo.thumbError ? "Can't preview this file" : ""}
          </span>
        )}
        <span className="photo-name">{photo.name}</span>
      </button>
    </div>
  );
}
