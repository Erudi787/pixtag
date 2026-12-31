import { useState } from "react";
import {
  ArrowsClockwiseIcon,
  CaretRightIcon,
  DownloadSimpleIcon,
  FileXIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  HardDrivesIcon,
  ImageIcon,
  XIcon,
} from "@phosphor-icons/react";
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
  /** Opens what a right-click offers for a folder. */
  onFolderMenu: (folder: FolderNode, x: number, y: number) => void;
  tags: Tag[];
  filter: Filter;
  onFilter: (filter: Filter) => void;
  onClearTags: () => void;
  playlists: Playlist[];
  /** The open playlist, which takes the place of a folder. */
  playlist: number | null;
  onPlaylist: (id: number) => void;
  onNewPlaylist: () => void;
  onPlaylistMenu: (playlist: Playlist, x: number, y: number) => void;
  /** How many files are gone from the folders. */
  missing: number;
  /** The page that is shown instead of a folder. */
  page: "missing" | "tags" | null;
  onMissing: () => void;
  onManageTags: () => void;
  onNewTags: () => void;
  onTagMenu: (tag: Tag, x: number, y: number) => void;
  onData: () => void;
  /** A newer version of pixtag to tell about. */
  update: string | null;
  /** The version that is running. */
  version: string;
  /** Offers to update pixtag, or to look for an update. */
  onUpdate: () => void;
  onHideUpdate: () => void;
}

export function Sidebar(props: Props) {
  const { tree, busy, onSelect, onAdd, onRescan, onRemove, onFolderMenu } = props;
  const {
    tags,
    filter,
    onFilter,
    onClearTags,
    playlists,
    playlist,
    onPlaylist,
    onNewPlaylist,
    onPlaylistMenu,
  } = props;
  const { missing, page, onMissing, onManageTags, onNewTags, onTagMenu, onData } = props;
  const { update, version, onUpdate, onHideUpdate } = props;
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
            onFolderMenu(node, event.clientX, event.clientY);
          }}
        >
          {node.children.length > 0 ? (
            <button
              className="twisty"
              aria-expanded={open}
              aria-label={`Subfolders of ${node.name}`}
              onClick={() => toggle(node.id)}
            >
              <CaretRightIcon size={12} weight="bold" />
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
            {selected === node.id ? <FolderOpenIcon /> : <FolderIcon />}
            <span>{node.name}</span>
          </button>
          <span className="count">{count(node).toLocaleString()}</span>
        </div>
        {selected === node.id && node.isRoot && (
          <div className="folder-actions">
            <button disabled={busy} onClick={() => onRescan(node.id)}>
              <ArrowsClockwiseIcon size={14} />
              Rescan
            </button>
            <button disabled={busy} onClick={() => onRemove(node)}>
              <XIcon size={14} />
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
          <ImageIcon />
          <span>All photos and videos</span>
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
            <FileXIcon />
            <span>Missing files</span>
          </button>
          <span className="count">{missing.toLocaleString()}</span>
        </div>
      )}
      <Playlists
        playlists={playlists}
        open={playlist}
        onOpen={onPlaylist}
        onNew={onNewPlaylist}
        onMenu={onPlaylistMenu}
      />
      <TagFilter
        tags={tags}
        filter={filter}
        onChange={onFilter}
        onClear={onClearTags}
        onMenu={onTagMenu}
        managing={page === "tags"}
        onManage={onManageTags}
        onNew={onNewTags}
      />
      {update && (
        <div className="update" role="status">
          <button title="Update pixtag" onClick={onUpdate}>
            <DownloadSimpleIcon />
            <span>Version {update} is out</span>
          </button>
          <button aria-label="Hide" title="Hide" onClick={onHideUpdate}>
            <XIcon size={12} />
          </button>
        </div>
      )}
      <button className="add-folder" disabled={busy} onClick={onAdd}>
        <FolderPlusIcon />
        Add folder
      </button>
      <div className="sidebar-end">
        <button className="data-button" disabled={busy} onClick={onData}>
          <HardDrivesIcon />
          Data location
        </button>
        <button className="data-button" title="Look for updates" onClick={onUpdate}>
          v{version}
        </button>
      </div>
    </nav>
  );
}
