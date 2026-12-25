import { useState } from "react";
import type { Filter, Playlist, Tag } from "../api";
import type { FolderNode } from "../folders";
import { Playlists } from "./Playlists";
import { TagFilter } from "./TagFilter";

interface Props {
  tree: FolderNode[];
  selected: number | null;
  busy: boolean;
  onSelect: (id: number | null) => void;
  onAdd: () => void;
  onRescan: (id: number) => void;
  onRemove: (folder: FolderNode) => void;
  onTag: (id: number) => void;
  tags: Tag[];
  filter: Filter;
  onFilter: (filter: Filter) => void;
  playlists: Playlist[];
  /** The open playlist, which takes the place of a folder. */
  playlist: number | null;
  onPlaylist: (id: number) => void;
  onNewPlaylist: () => void;
  /** How many files are gone from the folders. */
  missing: number;
  /** The page that is shown instead of a folder. */
  page: "missing" | "tags" | null;
  onMissing: () => void;
  onManageTags: () => void;
  onTagMenu: (tag: Tag, x: number, y: number) => void;
  onData: () => void;
}

export function Sidebar(props: Props) {
  const { tree, busy, onSelect, onAdd, onRescan, onRemove, onTag } = props;
  const { tags, filter, onFilter, playlists, playlist, onPlaylist, onNewPlaylist } = props;
  const { missing, page, onMissing, onManageTags, onTagMenu, onData } = props;
  const showsMissing = page === "missing";
  /** Undefined while something else is open instead of a folder. */
  const selected = playlist === null && page === null ? props.selected : undefined;
  const filtering = filter.tagIds.length > 0;
  const [collapsed, setCollapsed] = useState<ReadonlySet<number>>(new Set());
  /** What opening the folder shows: its photos, or what matches the filter. */
  const count = (node: FolderNode) => (filtering ? node.matches : node.total);
  const total = tree.reduce(
    (sum, node) => sum + count(node) + Number(filtering && node.isMatch),
    0,
  );

  const toggle = (id: number) => {
    const next = new Set(collapsed);
    if (!next.delete(id)) next.add(id);
    setCollapsed(next);
  };

  const renderNode = (node: FolderNode, depth: number) => {
    const open = !collapsed.has(node.id);
    return (
      <li key={node.id}>
        <div
          className="folder"
          data-selected={selected === node.id || undefined}
          data-empty={(filtering && !node.isMatch && node.matches === 0) || undefined}
          style={{ paddingLeft: depth * 14 }}
          onContextMenu={(event) => {
            event.preventDefault();
            onTag(node.id);
          }}
        >
          {node.children.length > 0 ? (
            <button
              className="twisty"
              aria-expanded={open}
              aria-label={`Subfolders of ${node.name}`}
              onClick={() => toggle(node.id)}
            >
              <svg viewBox="0 0 10 10" aria-hidden="true">
                <path d="M3 1.5 7 5 3 8.5" />
              </svg>
            </button>
          ) : (
            <span className="twisty" />
          )}
          <button
            className="folder-name"
            title={node.path}
            aria-current={selected === node.id || undefined}
            onClick={() => onSelect(node.id)}
          >
            {node.name}
          </button>
          <span className="count">{count(node).toLocaleString()}</span>
        </div>
        {selected === node.id && node.isRoot && (
          <div className="folder-actions">
            <button disabled={busy} onClick={() => onRescan(node.id)}>
              Rescan
            </button>
            <button disabled={busy} onClick={() => onRemove(node)}>
              Remove
            </button>
          </div>
        )}
        {open && node.children.length > 0 && (
          <ul>{node.children.map((child) => renderNode(child, depth + 1))}</ul>
        )}
      </li>
    );
  };

  return (
    <nav className="sidebar" aria-label="Folders">
      <div className="folder" data-selected={selected === null || undefined}>
        <span className="twisty" />
        <button
          className="folder-name"
          aria-current={selected === null || undefined}
          onClick={() => onSelect(null)}
        >
          All photos and videos
        </button>
        <span className="count">{total.toLocaleString()}</span>
      </div>
      <ul className="tree">{tree.map((node) => renderNode(node, 0))}</ul>
      {(missing > 0 || showsMissing) && (
        <div className="folder missing-row" data-selected={showsMissing || undefined}>
          <span className="twisty" />
          <button
            className="folder-name"
            aria-current={showsMissing || undefined}
            onClick={onMissing}
          >
            Missing files
          </button>
          <span className="count">{missing.toLocaleString()}</span>
        </div>
      )}
      <Playlists playlists={playlists} open={playlist} onOpen={onPlaylist} onNew={onNewPlaylist} />
      <TagFilter
        tags={tags}
        filter={filter}
        onChange={onFilter}
        onMenu={onTagMenu}
        managing={page === "tags"}
        onManage={onManageTags}
      />
      <button className="add-folder" disabled={busy} onClick={onAdd}>
        Add folder
      </button>
      <button className="data-button" disabled={busy} onClick={onData}>
        Data location
      </button>
    </nav>
  );
}
