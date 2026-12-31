import { useEffect, useId, useRef, useState } from "react";

interface Props {
  title: string;
  name: string;
  maxLength: number;
  /** What the input is for, shown while it is empty. */
  hint?: string;
  /** What the button says. */
  action: string;
  /** Rejects with a reason if the name cannot be used. */
  onSave: (name: string) => Promise<void>;
  onClose: () => void;
}

/** Asks for the name of a playlist or tag, or for several new tags. */
export function NameDialog({
  title,
  name,
  maxLength,
  hint = "Name",
  action,
  onSave,
  onClose,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const [text, setText] = useState(name);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    input.current?.select();
    return () => element.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="dialog tag-editor"
      aria-labelledby={`${id}-title`}
      onCancel={onClose}
    >
      <form
        className="tag-editor-body"
        onSubmit={(event) => {
          event.preventDefault();
          onSave(text).catch((e) => setError(String(e)));
        }}
      >
        <h2 id={`${id}-title`}>{title}</h2>
        <input
          ref={input}
          value={text}
          maxLength={maxLength}
          placeholder={hint}
          aria-label={hint}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setText(event.target.value)}
        />
        {error && (
          <p className="tag-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-end">
          <span />
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={!text.trim()}>
            {action}
          </button>
        </div>
      </form>
    </dialog>
  );
}
