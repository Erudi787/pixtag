import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import {
  InfoIcon,
  PencilSimpleIcon,
  PlayIcon,
  ShuffleIcon,
  TrashIcon,
  XIcon,
} from "@phosphor-icons/react";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { Playlist, PlaylistItem, Tag } from "../api";
import { countFiles, folderName, formatDuration, KINDS, parentPath } from "../folders";
import { PLAYLIST_SORTS, type PlaylistFilter, type PlaylistSort } from "../playlistOrder";
import { Choice } from "./Choice";
import { ReorderList, type ListControl } from "./ReorderList";

const ROW = 60;

interface Props {
  back: ReactNode;
  playlist: Playlist;
  /** What to show of it, sorted. */
  items: PlaylistItem[];
  /** How many there are without the filter. */
  total: number;
  sort: PlaylistSort;
  onSort: (sort: PlaylistSort) => void;
  filter: PlaylistFilter;
  onFilter: (filter: PlaylistFilter) => void;
  /** Tags to filter by. */
  tags: Tag[];
  /** Makes the shown order the user's own. */
  onKeepOrder: () => void;
  /** Plays from an item, or from the start or a random one if there is none. */
  onPlay: (item: PlaylistItem | null, shuffled: boolean) => void;
  onReorder: (items: PlaylistItem[]) => void;
  onRemove: (item: PlaylistItem) => void;
  /** Opens the details of an item, and what can be done with it. */
  onInspect: (item: PlaylistItem) => void;
  onRename: () => void;
  onDelete: () => void;
  /** An item to scroll to and focus, such as the last one played. */
  reveal: number | null;
}

/** Shows what is in a playlist in order, to play, move and remove them. */
export function PlaylistView(props: Props) {
  const {
    back,
    playlist,
    items,
    onPlay,
    onReorder,
    onRemove,
    onInspect,
    onRename,
    onDelete,
    reveal,
  } = props;
  const { total, sort, onSort, filter, onFilter, tags, onKeepOrder } = props;
  const filtered = filter.kind !== "all" || filter.tagId !== null;
  const movable = sort === "own" && !filtered;
  /** An order that is not saved and loaded again yet. */
  const [draft, setDraft] = useState<{ of: PlaylistItem[]; order: PlaylistItem[] } | null>(null);
  const shown = draft?.of === items ? draft.order : items;
  const length = items.reduce((sum, item) => sum + (item.durationMs ?? 0), 0);
  const list = useRef<ListControl>(null);
  const root = useRef<HTMLDivElement>(null);

  const revealItem = useEffectEvent((id: number) => {
    const index = shown.findIndex((item) => item.itemId === id);
    if (index < 0) return;
    list.current?.show(index);
    // The row may only be rendered once the scrolling has happened.
    const timer = setTimeout(() => {
      const row = root.current?.querySelector<HTMLElement>(`[data-id="${id}"] .play-row`);
      row?.focus({ preventScroll: true });
    }, 50);
    return () => clearTimeout(timer);
  });
  useEffect(() => (reveal === null ? undefined : revealItem(reveal)), [reveal]);

  return (
    <div className="page playlist" ref={root}>
      <header>
        {back}
        <h1>{playlist.name}</h1>
        <span className="summary">
          {countFiles(items)}
          {filtered && ` out of ${total.toLocaleString()}`}
          {length > 0 &&
            `, ${formatDuration(length)}${items.every((item) => item.video) ? "" : " of video"}`}
          {playlist.missing > 0 && `, ${playlist.missing.toLocaleString()} missing`}
        </span>
        <span className="header-actions">
          <button onClick={onRename}>
            <PencilSimpleIcon />
            Rename
          </button>
          <button onClick={onDelete}>
            <TrashIcon />
            Delete
          </button>
          <button disabled={items.length < 2} onClick={() => onPlay(null, true)}>
            <ShuffleIcon />
            Shuffle
          </button>
          <button
            className="primary"
            disabled={items.length === 0}
            onClick={() => onPlay(null, false)}
          >
            <PlayIcon weight="fill" />
            Play
          </button>
        </span>
      </header>
      {total > 0 && (
        <div className="list-options">
          <Choice label="Sort by" value={sort} options={PLAYLIST_SORTS} onChange={onSort} />
          <Choice
            label="Show"
            value={filter.kind}
            options={KINDS}
            onChange={(kind) => onFilter({ ...filter, kind })}
          />
          {tags.length > 0 && (
            <Choice
              label="Tag"
              value={String(filter.tagId ?? "")}
              options={[
                ["", "Any tag"],
                ...tags.map((t): [string, string] => [String(t.id), t.name]),
              ]}
              onChange={(id) => onFilter({ ...filter, tagId: id ? Number(id) : null })}
            />
          )}
          {filtered ? (
            <button onClick={() => onFilter({ kind: "all", tagId: null })}>
              <XIcon />
              Clear filter
            </button>
          ) : (
            sort !== "own" && (
              <button title="Replaces your own order, after asking" onClick={onKeepOrder}>
                Keep as my order
              </button>
            )
          )}
          {!movable && <span>Plays as shown. Your own order is kept.</span>}
        </div>
      )}
      {playlist.missing > 0 && (
        <p className="page-note">
          Missing files were moved, deleted, or are in a folder that is not in pixtag now. They
          return to their place once pixtag finds them again.
        </p>
      )}
      {items.length > 0 ? (
        <ReorderList
          items={shown}
          idOf={(item) => item.itemId}
          nameOf={(item) => item.name}
          label={`Files in ${playlist.name}`}
          rowHeight={ROW}
          byGrip
          fixed={!movable}
          onReorder={(order) => setDraft({ of: items, order })}
          onDrop={onReorder}
          control={list}
        >
          {(item, index) => (
            <>
              <button
                className="play-row"
                title={item.path}
                aria-label={`Play ${item.name}`}
                onClick={(event) => (event.altKey ? onInspect(item) : onPlay(item, false))}
                onContextMenu={(event) => {
                  event.preventDefault();
                  onInspect(item);
                }}
              >
                <span className="number">{(index + 1).toLocaleString()}</span>
                {item.thumb ? (
                  <img src={convertFileSrc(item.thumb)} alt="" draggable={false} />
                ) : (
                  <span className="no-image" />
                )}
                <span className="play-name">
                  <span>{item.name}</span>
                  <span>{folderName(parentPath(item.path))}</span>
                </span>
                <span className="count">
                  {item.durationMs !== null && formatDuration(item.durationMs)}
                </span>
              </button>
              <button
                className="remove-row"
                aria-label={`Details of ${item.name}`}
                title="Details (Alt+click or right-click the row)"
                onClick={() => onInspect(item)}
              >
                <InfoIcon />
              </button>
              <button
                className="remove-row"
                aria-label={`Remove ${item.name} from the playlist`}
                title="Remove from the playlist"
                onClick={() => onRemove(item)}
              >
                <XIcon size={14} />
              </button>
            </>
          )}
        </ReorderList>
      ) : (
        <div className="empty">
          <p hidden={total === 0}>Nothing in this playlist matches the filter.</p>
          <p hidden={total > 0}>
            Nothing here yet. Open a folder, select photos or videos and press A, or right-click one
            or a whole folder, to add them to this playlist.
          </p>
        </div>
      )}
    </div>
  );
}
