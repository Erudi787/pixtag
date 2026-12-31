import { PlusIcon, QueueIcon } from "@phosphor-icons/react";
import type { Playlist } from "../api";

interface Props {
  playlists: Playlist[];
  open: number | null;
  onOpen: (id: number) => void;
  onNew: () => void;
}

/** Lists the playlists in the sidebar. */
export function Playlists({ playlists, open, onOpen, onNew }: Props) {
  return (
    <section className="sidebar-section" aria-label="Playlists">
      <div className="section-head">
        <h2>Playlists</h2>
        <button title="Make an empty playlist" onClick={onNew}>
          <PlusIcon size={12} />
          New
        </button>
      </div>
      <ul>
        {playlists.map((playlist) => (
          <li
            key={playlist.id}
            className="folder playlist-row"
            data-selected={open === playlist.id || undefined}
          >
            <button
              className="folder-name"
              title={playlist.name}
              aria-current={open === playlist.id || undefined}
              onClick={() => onOpen(playlist.id)}
            >
              <QueueIcon />
              <span>{playlist.name}</span>
            </button>
            <span className="count">{playlist.count.toLocaleString()}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
