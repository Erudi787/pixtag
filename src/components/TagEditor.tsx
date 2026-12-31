import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { XIcon } from "@phosphor-icons/react";
import { api, type Tag, type Targets } from "../api";

const MAX_SUGGESTIONS = 8;
/** Not a comma, which can be part of a tag, such as "Paris, France". */
const SEPARATOR = ";";

interface Props {
  /** What is being tagged, such as "3 photos". */
  title: string;
  targets: Targets;
  /** The tags of each target. */
  current: number[][];
  tags: Tag[];
  dark: boolean;
  onChanged: () => void;
  onClose: () => void;
}

/** Shows the tags of some photos and folders, to add and remove them. */
export function TagEditor({ title, targets, current, tags, dark, onChanged, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const [text, setText] = useState("");
  /** The highlighted suggestion, or -1 to use what was typed. */
  const [active, setActive] = useState(-1);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    input.current?.focus();
    // Closing returns focus to where it was.
    return () => element.close();
  }, []);

  const uses = new Map<number, number>();
  for (const id of current.flat()) uses.set(id, (uses.get(id) ?? 0) + 1);
  const applied = tags.filter((tag) => uses.has(tag.id));

  // Several can be typed at once. Suggestions are for the one being typed.
  const names = splitNames(text);
  const split = text.lastIndexOf(SEPARATOR) + 1;
  const earlier = splitNames(text.slice(0, split));
  const typed = text.slice(split).trim().toLowerCase();
  const suggestions = tags
    // Some tags are only kept for folders that were removed.
    .filter((tag) => tag.uses > 0 && uses.get(tag.id) !== current.length)
    .filter((tag) => tag.name.toLowerCase().includes(typed))
    .filter((tag) => !earlier.some((name) => name.toLowerCase() === tag.name.toLowerCase()))
    .sort((a, b) => rank(a, typed) - rank(b, typed) || b.uses - a.uses)
    .slice(0, MAX_SUGGESTIONS);

  async function change(work: Promise<void>) {
    setError(null);
    try {
      await work;
      onChanged();
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    }
  }

  async function add(names: string[]) {
    const added = await change(api.addTags(targets, names));
    if (added) {
      setText("");
      setActive(-1);
    }
    input.current?.focus();
    return added;
  }

  /** What was typed, with the highlighted suggestion in place of the last one. */
  const chosen = suggestions[active];
  const entered = chosen ? [...earlier, chosen.name] : names;

  /** Closes the window, adding what is still in the input first. */
  async function finish() {
    if (entered.length === 0 || (await add(entered))) onClose();
  }

  async function remove(tag: Tag) {
    await change(api.removeTag(targets, tag.id));
    input.current?.focus();
  }

  const onKeyDown = (event: KeyboardEvent) => {
    // While an input method is composing, these keys belong to it.
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (entered.length > 0) void add(entered);
      else onClose();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const count = suggestions.length + 1;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive(((active + 1 + step + count) % count) - 1);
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
        <h2 id={`${id}-title`}>Tags for {title}</h2>
        {applied.length > 0 && (
          <ul className="tags">
            {applied.map((tag) => {
              const count = uses.get(tag.id)!;
              const partial = count < current.length;
              return (
                <li key={tag.id} className="tag" data-partial={partial || undefined}>
                  <span>{tag.name}</span>
                  {partial && (
                    <button title={`Add "${tag.name}" to all`} onClick={() => add([tag.name])}>
                      {count} of {current.length}
                    </button>
                  )}
                  <button aria-label={`Remove ${tag.name}`} onClick={() => remove(tag)}>
                    <XIcon size={12} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <input
          ref={input}
          value={text}
          maxLength={600}
          placeholder="Add tags, such as beach; summer"
          spellCheck={false}
          autoComplete="off"
          role="combobox"
          aria-label="Add tags, separated by semicolons"
          aria-expanded={suggestions.length > 0}
          aria-controls={`${id}-list`}
          aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined}
          onChange={(event) => {
            setText(event.target.value);
            setActive(-1);
          }}
          onKeyDown={onKeyDown}
        />
        <ul id={`${id}-list`} role="listbox" aria-label="Your tags" className="suggestions">
          {suggestions.map((tag, i) => (
            <li
              key={tag.id}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === active}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => add([...earlier, tag.name])}
            >
              <span>{tag.name}</span>
              <span className="count">{tag.uses.toLocaleString()}</span>
            </li>
          ))}
        </ul>
        {error && (
          <p className="tag-error" role="alert">
            {error}
          </p>
        )}
        <div className="tag-editor-end">
          <span>Enter adds what you typed</span>
          <button onClick={finish}>Done</button>
        </div>
      </div>
    </dialog>
  );
}

function splitNames(text: string): string[] {
  return text
    .split(SEPARATOR)
    .map((name) => name.trim())
    .filter(Boolean);
}

/** Exact matches first, then names starting with what was typed. */
function rank(tag: Tag, typed: string): number {
  const name = tag.name.toLowerCase();
  return name === typed ? 0 : name.startsWith(typed) ? 1 : 2;
}
