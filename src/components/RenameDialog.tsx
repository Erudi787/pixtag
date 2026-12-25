import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { api, type Photo, type Rename, type Renamed, type RenameProblem } from "../api";
import { countFiles, plural } from "../folders";
import { isMarkedVr } from "../vr";
import { DEFAULT_RULE, newNames, parseStart, type Rule } from "../rename";
import { ReorderList, type ListControl } from "./ReorderList";

const ROW = 48;
/** Wait for a pause in typing before checking names against the folder. */
const CHECK_MS = 150;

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
  const list = useRef<ListControl>(null);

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
        <ReorderList
          items={order}
          idOf={(photo) => photo.id}
          nameOf={(photo) => photo.name}
          label="New names"
          rowHeight={ROW}
          onReorder={setOrder}
          control={list}
        >
          {(photo, index) => {
            const { name } = renames[index];
            const problem = problems.get(photo.id);
            return (
              <>
                {photo.thumb ? (
                  <img src={convertFileSrc(photo.thumb)} alt="" draggable={false} />
                ) : (
                  <span className="no-image" />
                )}
                <span className="old-name" title={photo.name}>
                  {photo.name}
                </span>
                <span aria-hidden="true">→</span>
                <span className="new-name" data-problem={problem && true} title={name}>
                  <span>{name}</span>
                  {problem && <span>{problem}</span>}
                </span>
              </>
            );
          }}
        </ReorderList>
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
