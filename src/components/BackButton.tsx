import { ArrowLeftIcon } from "@phosphor-icons/react";

/** Returns to what was open before. There is nothing to return to without `onClick`. */
export function BackButton({ onClick }: { onClick: (() => void) | null }) {
  return (
    <button
      className="back"
      aria-label="Back"
      title="Back (Backspace)"
      disabled={!onClick}
      onClick={() => onClick?.()}
    >
      <ArrowLeftIcon />
    </button>
  );
}
