import { useEffect, useId, useRef } from "react";
import {
  AppWindowIcon,
  ArrowLineDownIcon,
  ArrowLineUpIcon,
  CopyIcon,
  FolderOpenIcon,
  PlayIcon,
  TagIcon,
  XIcon,
} from "@phosphor-icons/react";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { PlaylistItem } from "../api";
import { plural } from "../folders";
import { FileDetails } from "./FileDetails";

interface Props {
  item: PlaylistItem;
  /** Everything in the playlist, in order. */
  items: PlaylistItem[];
  /** Whether they are shown in this order, so that moving it means something. */
  movable: boolean;
  playlist: string;
  tags: string[];
  onPlay: () => void;
  /** Moves it to this place, counted from zero. */
  onMove: (to: number) => void;
  onRepeat: () => void;
  onTag: () => void;
  onShowFolder: () => void;
  onOpen: () => void;
  onRemove: () => void;
  onClose: () => void;
}

/** Tells about something in a playlist, and offers what can be done with it. */
export function ItemDetails(props: Props) {
  const { item, items, movable, playlist, tags, onMove, onClose } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    // Closing returns focus to where it was.
    return () => element.close();
  }, []);

  const place = items.indexOf(item);
  const last = items.length - 1;
  const copies = items.filter((other) => other.id === item.id).length;
  const actions = [
    { icon: <PlayIcon weight="fill" />, label: "Play from here", run: props.onPlay },
    { icon: <TagIcon />, label: "Edit tags", run: props.onTag },
    {
      icon: <ArrowLineUpIcon />,
      label: "Move to the top",
      run: () => onMove(0),
      disabled: !movable || place === 0,
    },
    {
      icon: <ArrowLineDownIcon />,
      label: "Move to the end",
      run: () => onMove(last),
      disabled: !movable || place === last,
    },
    { icon: <CopyIcon />, label: "Add once more", run: props.onRepeat },
    { icon: <FolderOpenIcon />, label: "Show in its folder", run: props.onShowFolder },
    { icon: <AppWindowIcon />, label: "Open in another app", run: props.onOpen },
    { icon: <XIcon />, label: "Remove from playlist", run: props.onRemove },
  ];

  return (
    <dialog
      ref={dialog}
      className="dialog item-details"
      aria-labelledby={`${id}-title`}
      onCancel={onClose}
      onClick={(event) => event.target === dialog.current && onClose()}
    >
      <div className="tag-editor-body">
        <div className="item-head">
          {item.thumb ? (
            <img src={convertFileSrc(item.thumb)} alt="" draggable={false} />
          ) : (
            <span className="no-image" />
          )}
          <div>
            <h2 id={`${id}-title`}>{item.name}</h2>
            <p>
              {movable
                ? `Number ${(place + 1).toLocaleString()} of ${items.length.toLocaleString()} in `
                : "In "}
              {playlist}
              {copies > 1 && `, which has it ${plural(copies, "time")}`}
            </p>
          </div>
        </div>
        <div className="item-actions">
          {actions.map(({ icon, label, run, disabled }) => (
            <button
              key={label}
              disabled={disabled}
              onClick={() => {
                onClose();
                run();
              }}
            >
              {icon}
              {label}
            </button>
          ))}
        </div>
        <FileDetails
          photo={item}
          size={item.width && item.height ? { width: item.width, height: item.height } : null}
          tags={tags}
        />
        <div className="tag-editor-end">
          <span />
          <button onClick={onClose}>Close</button>
        </div>
      </div>
    </dialog>
  );
}
