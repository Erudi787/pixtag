import { useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { Photo } from "../api";

const MIN_TILE = 168;
const GAP = 12;
const PADDING = 16;
const CAPTION = 24;

/** Shows photos in rows, rendering only those near the visible area. */
export function PhotoGrid({ photos }: { photos: Photo[] }) {
  const scroller = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const inner = Math.max(width - PADDING * 2, 0);
  const columns = Math.max(1, Math.floor((inner + GAP) / (MIN_TILE + GAP)));
  const tile = (inner - GAP * (columns - 1)) / columns;
  const rowHeight = Math.max(tile, 1) + CAPTION + GAP;

  const virtualizer = useVirtualizer({
    count: width > 0 ? Math.ceil(photos.length / columns) : 0,
    getScrollElement: () => scroller.current,
    estimateSize: () => rowHeight,
    overscan: 3,
    paddingStart: PADDING,
    paddingEnd: PADDING,
  });

  // Row heights are cached, so resizing the window has to clear them.
  useEffect(() => virtualizer.measure(), [virtualizer, rowHeight]);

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
            {photos.slice(row.index * columns, (row.index + 1) * columns).map((photo) => (
              <Tile key={photo.id} photo={photo} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function Tile({ photo }: { photo: Photo }) {
  return (
    <figure role="listitem" title={photo.path}>
      {photo.thumb ? (
        <img src={convertFileSrc(photo.thumb)} alt="" decoding="async" draggable={false} />
      ) : (
        <div className="no-thumb" title={photo.thumbError ?? undefined}>
          {photo.thumbError ? "Can't preview this file" : ""}
        </div>
      )}
      <figcaption>{photo.name}</figcaption>
    </figure>
  );
}
