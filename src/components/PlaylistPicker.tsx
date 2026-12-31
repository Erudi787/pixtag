import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { api, type Photo, type Playlist } from "../api";
import { countFiles } from "../folders";

interface Props {
  /** What to add, in order. */
  files: Photo[];
  /** The folder they are in, when adding all of it. */
  from?: string;
  playlists: Playlist[];
  dark: boolean;
  onAdded: (playlist: string) => void;
  onClose: () => void;
}

/** Adds photos and videos to a playlist, which can be a new one. */
export function PlaylistPicker({ files, from, playlists, dark, onAdded, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    input.current?.focus();
    // Closing returns focus to where it was.
    return () => element.close();
  }, []);

  const typed = text.split(/\s+/).filter(Boolean).join(" ");
  const lower = typed.toLowerCase();
  const choices: { id: number | null; name: string; count?: number }[] = playlists.filter(
    ({ name }) => name.toLowerCase().includes(lower),
  );
  if (typed && !playlists.some(({ name }) => name.toLowerCase() === lower)) {
    choices.push({ id: null, name: typed });
  }

  async function choose(choice: (typeof choices)[number] | undefined) {
    if (!choice || working) return;
    setWorking(true);
    setError(null);
    try {
      const playlist = choice.id ?? (await api.createPlaylist(choice.name));
      await api.addToPlaylist(
        playlist,
        files.map((file) => file.id),
      );
      onAdded(choice.name);
    } catch (e) {
      setError(String(e));
      setWorking(false);
    }
  }

  const onKeyDown = (event: KeyboardEvent) => {
    // While an input method is composing, these keys belong to it.
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      void choose(choices[active]);
    } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && choices.length > 0) {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = (active + step + choices.length) % choices.length;
      setActive(next);
      document.getElementById(`${id}-${next}`)?.scrollIntoView({ block: "nearest" });
    }
  };

  return (
    <dialog
      ref={dialog}
      className="dialog tag-editor"
      data-dark={dark || undefined}
      aria-labelledby={`${id}-title`}
      onCancel={onClose}
      onClick={(event) => event.target === dialog.current && onClose()}
    >
      <div className="tag-editor-body">
        <h2 id={`${id}-title`}>
          Add {countFiles(files)} {from && `from ${from} `}to a playlist
        </h2>
        <input
          ref={input}
          value={text}
          maxLength={80}
          placeholder={
            playlists.length > 0 ? "Find a playlist, or name a new one" : "Name a new playlist"
          }
          spellCheck={false}
          autoComplete="off"
          role="combobox"
          aria-label="Playlist"
          aria-expanded={choices.length > 0}
          aria-controls={`${id}-list`}
          aria-activedescendant={choices[active] ? `${id}-${active}` : undefined}
          onChange={(event) => {
            setText(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
        <ul
          id={`${id}-list`}
          role="listbox"
          aria-label="Your playlists"
          className="suggestions choices"
        >
          {choices.map((choice, i) => (
            <li
              key={choice.id ?? "new"}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === active}
              onPointerDown={(event) => event.preventDefault()}
              onPointerEnter={() => setActive(i)}
              onClick={() => choose(choice)}
            >
              <span>{choice.id === null ? `New playlist "${choice.name}"` : choice.name}</span>
              <span className="count">{choice.count?.toLocaleString()}</span>
            </li>
          ))}
        </ul>
        {error && (
          <p className="tag-error" role="alert">
            {error}
          </p>
        )}
        <div className="tag-editor-end">
          <span>{choices.length > 0 && "Enter adds to the marked playlist"}</span>
          <button onClick={onClose}>Cancel</button>
        </div>
      </div>
    </dialog>
  );
}
