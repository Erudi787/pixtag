import {
  PauseIcon,
  PlayIcon,
  RepeatIcon,
  RepeatOnceIcon,
  ShuffleIcon,
} from "@phosphor-icons/react";
import type { Loop } from "../queue";

/** Plays or pauses, as Space does. */
export function PlayButton({ paused, onClick }: { paused: boolean; onClick: () => void }) {
  return (
    <button
      aria-label={paused ? "Play" : "Pause"}
      title={paused ? "Play (Space)" : "Pause (Space)"}
      onClick={onClick}
    >
      {paused ? <PlayIcon weight="fill" /> : <PauseIcon weight="fill" />}
    </button>
  );
}

export function ShuffleButton({ shuffled, onClick }: { shuffled: boolean; onClick: () => void }) {
  return (
    <button aria-pressed={shuffled} aria-label="Shuffle" title="Shuffle (S)" onClick={onClick}>
      <ShuffleIcon />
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
      aria-pressed={loop !== "off"}
      aria-label={label}
      title={`${label} (R)`}
      onClick={onClick}
    >
      {loop === "one" ? <RepeatOnceIcon /> : <RepeatIcon />}
    </button>
  );
}
