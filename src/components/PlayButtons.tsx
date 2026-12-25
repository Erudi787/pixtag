import type { Loop } from "../queue";

/** Plays or pauses, as Space does. */
export function PlayButton({ paused, onClick }: { paused: boolean; onClick: () => void }) {
  return (
    <button
      aria-label={paused ? "Play" : "Pause"}
      title={paused ? "Play (Space)" : "Pause (Space)"}
      onClick={onClick}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d={paused ? "M4 2v12l10-6z" : "M4 2h3v12H4zM9 2h3v12H9z"} />
      </svg>
    </button>
  );
}

export function ShuffleButton({ shuffled, onClick }: { shuffled: boolean; onClick: () => void }) {
  return (
    <button aria-pressed={shuffled} aria-label="Shuffle" title="Shuffle (S)" onClick={onClick}>
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path className="line" d="M1 4.5h2.5l6 7H14M1 11.5h2.5l1.8-2M7.8 6.5l1.7-2H14" />
        <path className="line" d="m12 2.5 2 2-2 2M12 9.5l2 2-2 2" />
      </svg>
    </button>
  );
}

interface LoopProps {
  loop: Loop;
  /** What repeats when only one thing does. */
  one: "video" | "photo";
  onClick: () => void;
}

export function LoopButton({ loop, one, onClick }: LoopProps) {
  const label = {
    off: "Loop is off",
    all: "Looping the playlist",
    one: one === "video" ? "Looping this video" : "Staying on this photo",
  }[loop];
  return (
    <button
      className="loop"
      aria-pressed={loop !== "off"}
      aria-label={label}
      title={`${label} (R)`}
      onClick={onClick}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path className="line" d="M2 7.5V6.5a2 2 0 0 1 2-2h9M14 8.5v1a2 2 0 0 1-2 2H3" />
        <path className="line" d="m11.5 2.5 2 2-2 2M4.5 9.5l-2 2 2 2" />
      </svg>
      {loop === "one" && <span aria-hidden="true">1</span>}
    </button>
  );
}
