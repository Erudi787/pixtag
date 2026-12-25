import type { MouseEvent } from "react";
import type { Loop } from "../queue";
import { LoopButton, PlayButton, ShuffleButton } from "./PlayButtons";

/** How long to show each photo, in seconds. */
export const PHOTO_SECONDS = [2, 3, 5, 10, 20, 30, 60];

interface Props {
  onClick: (event: MouseEvent) => void;
  playing: boolean;
  onPlay: () => void;
  seconds: number;
  onSeconds: (seconds: number) => void;
  loop: Loop;
  onLoop: () => void;
  shuffled: boolean;
  onShuffle: () => void;
  /** Gives the keyboard back to the viewer. */
  onDone: () => void;
}

/** Runs through the photos of a playlist by itself. */
export function PhotoControls(props: Props) {
  const { playing, onPlay, seconds, onSeconds, loop, onLoop, shuffled, onShuffle } = props;
  return (
    <div className="video-controls photo-controls" onClick={props.onClick}>
      <PlayButton paused={!playing} onClick={onPlay} />
      <select
        aria-label="Seconds per photo"
        title="How long to show each photo"
        value={seconds}
        onChange={(event) => {
          onSeconds(Number(event.target.value));
          props.onDone();
        }}
      >
        {PHOTO_SECONDS.map((value) => (
          <option key={value} value={value}>
            {value} s per photo
          </option>
        ))}
      </select>
      <ShuffleButton shuffled={shuffled} onClick={onShuffle} />
      <LoopButton loop={loop} one="photo" onClick={onLoop} />
    </div>
  );
}
