import { useEffect, useRef } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { Photo } from "../api";
import { formatDuration } from "../folders";
import { entryKey } from "../selection";

interface Props {
  name: string;
  /** In the order they play. */
  items: Photo[];
  index: number;
  onShow: (index: number) => void;
}

/** Shows what plays next in a playlist, to jump to any of it. */
export function QueuePanel({ name, items, index, onShow }: Props) {
  const current = useRef<HTMLLIElement>(null);
  useEffect(() => {
    // Returns a promise in newer browsers, which React would take for a cleanup.
    void current.current?.scrollIntoView({ block: "nearest" });
  }, [index, items]);

  return (
    <aside className="info queue" aria-label="Queue">
      <h3>{name}</h3>
      <ol>
        {items.map((item, i) => (
          <li key={entryKey(item)} ref={i === index ? current : undefined}>
            <button
              title={item.name}
              aria-current={i === index || undefined}
              onClick={() => onShow(i)}
            >
              {item.thumb ? (
                <img
                  src={convertFileSrc(item.thumb)}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  draggable={false}
                />
              ) : (
                <span className="no-image" />
              )}
              <span className="queue-name">{item.name}</span>
              <span className="count">
                {item.durationMs !== null && formatDuration(item.durationMs)}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </aside>
  );
}
