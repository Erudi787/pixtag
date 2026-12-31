import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

interface Props {
  x: number;
  y: number;
  /** The hint is the key that does the same, if any. */
  items: { icon: ReactNode; label: string; hint?: string; run: () => void }[];
  onClose: () => void;
}

/** A small menu at the pointer. */
export function ContextMenu({ x, y, items, onClose }: Props) {
  const menu = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ x, y });

  // Kept inside the window, now that its size is known.
  useLayoutEffect(() => {
    const { width, height } = menu.current!.getBoundingClientRect();
    setAt({
      x: Math.max(0, Math.min(x, window.innerWidth - width - 4)),
      y: Math.max(0, Math.min(y, window.innerHeight - height - 4)),
    });
  }, [x, y]);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    menu.current!.querySelector("button")?.focus();
    return () => before?.focus({ preventScroll: true });
  }, []);

  return (
    <div
      ref={menu}
      className="menu"
      role="menu"
      style={{ left: at.x, top: at.y }}
      onContextMenu={(event) => event.preventDefault()}
      onBlur={(event) => !menu.current!.contains(event.relatedTarget) && onClose()}
      onKeyDown={(event) => {
        // The keys of what is behind must not act on it meanwhile.
        event.stopPropagation();
        if (event.key === "Escape" || event.key === "Tab") {
          event.preventDefault();
          onClose();
        }
        const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
        if (!step) return;
        event.preventDefault();
        const buttons = [...menu.current!.querySelectorAll("button")];
        const from = buttons.indexOf(document.activeElement as HTMLButtonElement);
        buttons[(from + step + buttons.length) % buttons.length].focus();
      }}
    >
      {items.map(({ icon, label, hint, run }) => (
        <button
          key={label}
          role="menuitem"
          onPointerEnter={(event) => event.currentTarget.focus()}
          onClick={() => {
            onClose();
            run();
          }}
        >
          {icon}
          <span>{label}</span>
          {hint && <span className="count">{hint}</span>}
        </button>
      ))}
    </div>
  );
}
