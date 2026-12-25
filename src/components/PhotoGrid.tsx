import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { Photo } from "../api";
import { formatDuration, plural, type FolderNode } from "../folders";
import { folderKey, photoKey, type Selection } from "../selection";

const MIN_TILE = 168;
const GAP = 12;
const PADDING = 16;
const CAPTION = 24;

interface Props {
  folders: FolderNode[];
  photos: Photo[];
  selection: Selection;
  /** Names of the given tags. */
  tagNames: (ids: number[]) => string[];
  onSelect: (selection: Selection) => void;
  /** Opens what a right-click offers for a tile. */
  onMenu: (key: string, x: number, y: number) => void;
  onOpenFolder: (id: number) => void;
  onOpenPhoto: (photo: Photo) => void;
  /** A photo to scroll to and focus, such as the last one viewed. */
  reveal: Photo | null;
}

/** Shows folders, then photos, rendering only the rows near the visible area. */
export function PhotoGrid(props: Props) {
  const { folders, photos, selection, tagNames, onSelect, onMenu } = props;
  const { onOpenFolder, onOpenPhoto, reveal } = props;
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
  const keyAt = (index: number) =>
    index < folders.length
      ? folderKey(folders[index].id)
      : photoKey(photos[index - folders.length].id);

  /** The tile selected last, where a Shift+click range starts. */
  const anchor = useRef<string | null>(null);
  const toggle = (index: number, range: boolean) => {
    const key = keyAt(index);
    const next = new Set(selection);
    let start = -1;
    for (let i = 0; range && start < 0 && i < count; i++)
      if (keyAt(i) === anchor.current) start = i;
    if (start >= 0) {
      for (let i = Math.min(start, index); i <= Math.max(start, index); i++) next.add(keyAt(i));
    } else if (!next.delete(key)) {
      next.add(key);
    }
    anchor.current = key;
    onSelect(next);
  };

  const tileAt = (index: number) => {
    const folder = folders[index];
    const photo = photos[index - folders.length];
    if (!folder && !photo) return null;
    const key = keyAt(index);
    const tile = {
      id: key,
      name: (folder ?? photo).name,
      tags: tagNames((folder ?? photo).tagIds),
      selected: selection.has(key),
      onToggle: (range: boolean) => toggle(index, range),
      onMenu: (x: number, y: number) => onMenu(key, x, y),
    };
    /** Opens the tile, unless the click is meant to select it. */
    const click = (open: () => void) => (event: MouseEvent) => {
      if (event.ctrlKey || event.shiftKey || selection.size > 0) toggle(index, event.shiftKey);
      else open();
    };
    return (
      <Tile key={key} {...tile}>
        {folder ? (
          <FolderTile folder={folder} onClick={click(() => onOpenFolder(folder.id))} />
        ) : (
          <PhotoTile photo={photo} onClick={click(() => onOpenPhoto(photo))} />
        )}
      </Tile>
    );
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
    <div
      className="grid"
      data-selecting={selection.size > 0 || undefined}
      ref={scroller}
      tabIndex={0}
      aria-label="Photos"
    >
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

interface TileProps {
  id: string;
  name: string;
  tags: string[];
  selected: boolean;
  onToggle: (range: boolean) => void;
  onMenu: (x: number, y: number) => void;
  children: ReactNode;
}

/** What photo and folder tiles share: selecting them, and their tags. */
function Tile({ id, name, tags, selected, onToggle, onMenu, children }: TileProps) {
  return (
    <div
      role="listitem"
      className="tile"
      data-key={id}
      data-selected={selected || undefined}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu(event.clientX, event.clientY);
      }}
    >
      {children}
      <button
        className="check"
        role="checkbox"
        aria-checked={selected}
        aria-label={`Select ${name}`}
        onClick={(event) => onToggle(event.shiftKey)}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d="m2.5 6.5 2.5 2.5 4.5-5.5" />
        </svg>
      </button>
      {tags.length > 0 && (
        <span className="tile-tags" title={tags.join(", ")}>
          {tags.join(", ")}
        </span>
      )}
    </div>
  );
}

type Click = (event: MouseEvent) => void;

function FolderTile({ folder, onClick }: { folder: FolderNode; onClick: Click }) {
  return (
    <button
      className="folder-tile"
      title={folder.path}
      aria-label={`Open ${folder.name}, ${plural(folder.total, "item")}`}
      onClick={onClick}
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
  );
}

function PhotoTile({ photo, onClick }: { photo: Photo; onClick: Click }) {
  return (
    <button className="photo-tile" data-photo={photo.id} title={photo.path} onClick={onClick}>
      {photo.thumb ? (
        <img src={convertFileSrc(photo.thumb)} alt="" decoding="async" draggable={false} />
      ) : (
        <span className="no-thumb" title={photo.thumbError ?? undefined}>
          {photo.thumbError && (photo.video ? "No preview" : "Can't preview this file")}
        </span>
      )}
      {photo.video && (
        <span className="video-mark">
          <svg viewBox="0 0 10 10" role="img" aria-label="Video">
            <path d="M2 1v8l7-4z" />
          </svg>
          {photo.durationMs !== null && formatDuration(photo.durationMs)}
        </span>
      )}
      <span className="photo-name">{photo.name}</span>
    </button>
  );
}
