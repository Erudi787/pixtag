import {
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useVirtualizer } from "@tanstack/react-virtual";
import { api, type Photo, type Rename, type Renamed, type RenameProblem } from "../api";
import { countFiles, plural } from "../folders";
import { isMarkedVr } from "../vr";
import { DEFAULT_RULE, newNames, parseStart, type Rule } from "../rename";

const ROW = 48;
/** Wait for a pause in typing before checking names against the folder. */
const CHECK_MS = 150;
/** Dragging this close to the edge of the list scrolls it. */
const EDGE = 40;

const MODES = { replace: "Replace", prefix: "Prefix", suffix: "Suffix", insert: "Insert" };
const COUNTERS = { number: "1, 2, 3", lower: "a, b, c", upper: "A, B, C", none: "None" };
const SEPARATORS = { _: "Underscore _", "-": "Hyphen -", " ": "Space", "": "None" };

interface Props {
  photos: Photo[];
  folder: { id: number; name: string };
  /** Selected photos that are left out, as they are in subfolders. */
  skipped: number;
  /** Renames the photos. Rejects if that failed. */
  onRename: (renames: Rename[]) => Promise<void>;
  onUndo: (last: Renamed) => void;
  onClose: () => void;
}

/** Sets up new names for photos, showing each one before anything changes. */
export function RenameDialog({ photos, folder, skipped, onRename, onUndo, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const text = useRef<HTMLInputElement>(null);
  const id = useId();
  const [rule, setRule] = useState<Rule>(DEFAULT_RULE);
  const [order, setOrder] = useState(photos);
  /** The outcome of checking some names, so that newer names are never trusted unchecked. */
  const [checked, setChecked] = useState<{ renames: Rename[]; problems: RenameProblem[] }>();
  const [last, setLast] = useState<Renamed | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    text.current?.focus();
    return () => element.close();
  }, []);

  useEffect(() => {
    api
      .lastRename(folder.id)
      .then(setLast)
      .catch((e) => setError(String(e)));
  }, [folder.id]);

  const renames = useMemo(() => {
    const names = newNames(
      order.map((photo) => photo.name),
      rule,
    );
    return order.map((photo, i) => ({ id: photo.id, name: names[i] }));
  }, [order, rule]);

  useEffect(() => {
    let stale = false;
    const timer = setTimeout(() => {
      api
        .checkRename(renames)
        .then((problems) => {
          if (stale) return;
          setChecked({ renames, problems });
          setError(null);
        })
        .catch((e) => !stale && setError(String(e)));
    }, CHECK_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [renames]);

  const change = (part: Partial<Rule>) => setRule({ ...rule, ...part });
  const badStart = parseStart(rule) === null;
  const problems = new Map(checked?.problems.map((problem) => [problem.id, problem.message]));
  const changes = renames.filter((rename, i) => rename.name !== order[i].name).length;
  const ready = checked?.renames === renames && problems.size === 0 && !badStart && changes > 0;
  const unmarked = order.filter(
    (photo, i) => photo.video && isMarkedVr(photo.name) && !isMarkedVr(renames[i].name),
  ).length;
  const beyondZ =
    (rule.counter === "lower" || rule.counter === "upper") &&
    (parseStart(rule) ?? 1) + order.length - 1 > 26;

  async function apply() {
    setWorking(true);
    try {
      await onRename(renames);
    } catch (e) {
      setError(String(e));
      setWorking(false);
    }
  }

  const firstProblem = order.findIndex((photo) => problems.has(photo.id));
  const list = useRef<{ show: (index: number) => void }>(null);

  return (
    <dialog
      ref={dialog}
      className="dialog rename"
      aria-labelledby={`${id}-title`}
      onCancel={(event) => (working ? event.preventDefault() : onClose())}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (ready && !working) void apply();
        }}
      >
        <h2 id={`${id}-title`}>
          Rename {countFiles(photos)} in {folder.name}
        </h2>
        {skipped > 0 && (
          <p className="hint">{plural(skipped, "selected file")} in subfolders left out.</p>
        )}
        <div className="modes" role="group" aria-label="What to do with the old name">
          {Object.entries(MODES).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              aria-pressed={rule.mode === mode}
              onClick={() => change({ mode: mode as Rule["mode"] })}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="fields">
          <Field label="Text">
            <input
              ref={text}
              value={rule.text}
              placeholder="Optional"
              spellCheck={false}
              onChange={(event) => change({ text: event.target.value })}
            />
          </Field>
          <Field label="Count with">
            <Select
              value={rule.counter}
              options={COUNTERS}
              onChange={(counter) =>
                // A start of "a" means nothing for numbers, nor "1" for letters.
                change({ counter, start: counter === "number" ? "1" : "a" })
              }
            />
          </Field>
          {rule.counter !== "none" && (
            <Field label="Start at">
              <input
                className="short"
                value={rule.start}
                aria-invalid={badStart}
                onChange={(event) => change({ start: event.target.value })}
              />
            </Field>
          )}
          {rule.counter === "number" && (
            <Field label="Digits">
              <select
                value={rule.digits}
                onChange={(event) => change({ digits: Number(event.target.value) })}
              >
                <option value={0}>Auto</option>
                {[1, 2, 3, 4, 5, 6].map((digits) => (
                  <option key={digits} value={digits}>
                    {"1".padStart(digits, "0")}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label="Separator">
            <Select
              value={rule.separator}
              options={SEPARATORS}
              onChange={(separator) => change({ separator })}
            />
          </Field>
          {rule.mode === "insert" && (
            <Field label="After character">
              <input
                className="short"
                type="number"
                min={0}
                max={255}
                value={rule.position}
                onChange={(event) =>
                  change({ position: Math.max(0, Math.floor(Number(event.target.value))) })
                }
              />
            </Field>
          )}
        </div>
        {beyondZ && (
          <p className="hint">After z comes aa, which sorts by name right after a, not after z.</p>
        )}
        <RenameList
          photos={order}
          names={renames.map((rename) => rename.name)}
          problems={problems}
          onReorder={setOrder}
          control={list}
        />
        <p
          className="rename-state"
          role="status"
          data-error={error || badStart || problems.size > 0}
        >
          {error ??
            (badStart ? (
              `Start at needs ${rule.counter === "number" ? "a number" : "letters, such as a"}.`
            ) : problems.size > 0 ? (
              <>
                {plural(problems.size, "name")} can't be used.{" "}
                <button type="button" onClick={() => list.current?.show(firstProblem)}>
                  Show
                </button>
              </>
            ) : changes === 0 ? (
              "These files already have those names."
            ) : unmarked > 0 ? (
              `${plural(unmarked, "VR video")} will lose the part of the name that tells players ` +
              "how to show it, such as 180_LR."
            ) : (
              "Drag files to change their order. File types stay the same."
            ))}
        </p>
        <div className="dialog-end">
          {last && (
            <button type="button" disabled={working} onClick={() => onUndo(last)}>
              Undo last rename ({plural(last.count, "file")})
            </button>
          )}
          {order !== photos && (
            <button type="button" disabled={working} onClick={() => setOrder(photos)}>
              Reset order
            </button>
          )}
          <span />
          <button type="button" disabled={working} onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={!ready || working}>
            {working ? "Renaming…" : `Rename ${plural(changes, "file")}`}
          </button>
        </div>
      </form>
    </dialog>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label>
      <span>{label}</span>
      {children}
    </label>
  );
}

function Select<T extends string>(props: {
  value: T;
  options: Record<T, string>;
  onChange: (value: T) => void;
}) {
  return (
    <select value={props.value} onChange={(event) => props.onChange(event.target.value as T)}>
      {Object.entries<string>(props.options).map(([value, label]) => (
        <option key={value} value={value}>
          {label}
        </option>
      ))}
    </select>
  );
}

interface ListProps {
  photos: Photo[];
  names: string[];
  problems: Map<number, string>;
  onReorder: (photos: Photo[]) => void;
  control: Ref<{ show: (index: number) => void }>;
}

/** Old and new names, in an order that can be changed by dragging. */
function RenameList({ photos, names, problems, onReorder, control }: ListProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const pointer = useRef(0);
  const virtualizer = useVirtualizer({
    count: photos.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW,
    overscan: 5,
    getItemKey: (index) => photos[index].id,
  });
  useImperativeHandle(control, () => ({
    show: (index) => virtualizer.scrollToIndex(index, { align: "center" }),
  }));

  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= photos.length) return;
    const next = [...photos];
    next.splice(to, 0, ...next.splice(from, 1));
    onReorder(next);
  };

  /** Moves the dragged photo to the row under the pointer. */
  const follow = useEffectEvent(() => {
    const element = scroller.current!;
    const box = element.getBoundingClientRect();
    const past = Math.min(0, pointer.current - box.top - EDGE);
    const beyond = Math.max(0, pointer.current - box.bottom + EDGE);
    element.scrollTop += (past + beyond) / 3;
    const y = Math.min(Math.max(pointer.current, box.top), box.bottom - 1) - box.top;
    const row = Math.floor((y + element.scrollTop) / ROW);
    const from = photos.findIndex((photo) => photo.id === dragging);
    move(from, Math.min(row, photos.length - 1));
  });
  useEffect(() => {
    if (dragging === null) return;
    let frame = requestAnimationFrame(function step() {
      follow();
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [dragging]);

  return (
    <div
      className="rename-list"
      ref={scroller}
      tabIndex={0}
      aria-label="New names"
      onPointerMove={(event) => {
        pointer.current = event.clientY;
      }}
      onLostPointerCapture={() => setDragging(null)}
    >
      <ol style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map(({ key, index, start }) => {
          const photo = photos[index];
          const problem = problems.get(photo.id);
          return (
            <li
              key={key}
              data-id={photo.id}
              data-dragging={dragging === photo.id || undefined}
              aria-posinset={index + 1}
              aria-setsize={photos.length}
              style={{ height: ROW, transform: `translateY(${start}px)` }}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                pointer.current = event.clientY;
                setDragging(photo.id);
                scroller.current!.setPointerCapture(event.pointerId);
              }}
            >
              <button
                type="button"
                className="grip"
                aria-label={`Move ${photo.name}`}
                title="Drag, or press Up and Down"
                onKeyDown={(event) => {
                  const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
                  if (!step) return;
                  event.preventDefault();
                  move(index, index + step);
                  virtualizer.scrollToIndex(Math.max(0, index + step));
                }}
              >
                <svg viewBox="0 0 10 16" aria-hidden="true">
                  <path d="M3 3h.01M7 3h.01M3 8h.01M7 8h.01M3 13h.01M7 13h.01" />
                </svg>
              </button>
              {photo.thumb ? (
                <img src={convertFileSrc(photo.thumb)} alt="" draggable={false} />
              ) : (
                <span className="no-image" />
              )}
              <span className="old-name" title={photo.name}>
                {photo.name}
              </span>
              <span aria-hidden="true">→</span>
              <span className="new-name" data-problem={problem && true} title={names[index]}>
                <span>{names[index]}</span>
                {problem && <span>{problem}</span>}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
