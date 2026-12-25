import { useEffect, useReducer, type MouseEvent } from "react";
import { formatDuration } from "../folders";
import type { Loop } from "../queue";
import { VR_MODES, type Look } from "../vr";
import { SeekBar } from "./SeekBar";

export const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 3, 4];

/** In seconds. */
export const SEEK_STEPS = [1, 5, 10, 15, 30, 60];

const EVENTS = [
  "loadedmetadata",
  "durationchange",
  "timeupdate",
  "seeking",
  "play",
  "pause",
  "ended",
  "volumechange",
];

const LOOPS: Record<Loop, string> = {
  off: "Loop is off",
  all: "Looping the playlist",
  one: "Looping this video",
};

interface Props {
  onClick: (event: MouseEvent) => void;
  video: HTMLVideoElement;
  speed: number;
  onSpeed: (speed: number) => void;
  /** How many seconds the arrow keys go back or forward. */
  seekStep: number;
  onSeekStep: (seconds: number) => void;
  /** A key of `VR_MODES`, or null when the video is shown as it is. */
  vrMode: string | null;
  /** Where to look in a VR video. */
  look: Look;
  onVr: () => void;
  onVrMode: (mode: string) => void;
  loop: Loop;
  onLoop: () => void;
  /** Whether a playlist is shuffled, or null outside playlists. */
  shuffled: boolean | null;
  onShuffle: () => void;
  /** Whether the next video plays by itself, or null in playlists, where it always does. */
  autoplay: boolean | null;
  onAutoplay: () => void;
  /** Called after using a control with the mouse, to give the keyboard back to the viewer. */
  onDone: () => void;
}

/** Plays, seeks, and sets the volume and speed of a video. */
export function VideoControls(props: Props) {
  const { video, speed, onSpeed, seekStep, onSeekStep, vrMode, look, onVr, onVrMode, onDone } =
    props;
  const { loop, onLoop, shuffled, onShuffle, autoplay, onAutoplay } = props;
  // The video element holds the state; this only draws it again when it changes.
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    for (const event of EVENTS) video.addEventListener(event, redraw);
    return () => {
      for (const event of EVENTS) video.removeEventListener(event, redraw);
    };
  }, [video]);

  const duration = Number.isFinite(video.duration) ? video.duration : 0;
  const silent = video.muted || video.volume === 0;
  const position = `${time(video.currentTime)} / ${time(duration)}`;

  return (
    <div className="video-controls" onClick={props.onClick}>
      <button
        aria-label={video.paused ? "Play" : "Pause"}
        title={video.paused ? "Play (Space)" : "Pause (Space)"}
        onClick={() => togglePlay(video)}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d={video.paused ? "M4 2v12l10-6z" : "M4 2h3v12H4zM9 2h3v12H9z"} />
        </svg>
      </button>
      <span className="video-time">{position}</span>
      <SeekBar
        key={video.src}
        video={video}
        vr={vrMode === null ? null : VR_MODES[vrMode]}
        look={look}
        onDone={onDone}
      />
      <button
        aria-label={silent ? "Unmute" : "Mute"}
        title={silent ? "Unmute (M)" : "Mute (M)"}
        onClick={() => toggleMute(video)}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M1 5.5h3L8 2v12l-4-3.5H1z" />
          <path className="line" d={silent ? "m10.5 6 4 4m0-4-4 4" : "M10.5 5.5a4 4 0 0 1 0 5"} />
        </svg>
      </button>
      <input
        className="volume"
        type="range"
        min={0}
        max={1}
        step={0.05}
        value={silent ? 0 : video.volume}
        aria-label="Volume"
        title="Volume (Up and Down)"
        onChange={(event) => setVolume(video, Number(event.target.value))}
        onPointerUp={onDone}
      />
      {autoplay !== null && (
        <button
          className="text-button"
          aria-pressed={autoplay}
          title="Play the next video when this one ends"
          onClick={onAutoplay}
        >
          Autoplay
        </button>
      )}
      {shuffled !== null && (
        <button
          aria-pressed={shuffled}
          aria-label="Shuffle"
          title="Shuffle (S)"
          onClick={onShuffle}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path className="line" d="M1 4.5h2.5l6 7H14M1 11.5h2.5l1.8-2M7.8 6.5l1.7-2H14" />
            <path className="line" d="m12 2.5 2 2-2 2M12 9.5l2 2-2 2" />
          </svg>
        </button>
      )}
      <button
        className="loop"
        aria-pressed={loop !== "off"}
        aria-label={LOOPS[loop]}
        title={`${LOOPS[loop]} (R)`}
        onClick={onLoop}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path className="line" d="M2 7.5V6.5a2 2 0 0 1 2-2h9M14 8.5v1a2 2 0 0 1-2 2H3" />
          <path className="line" d="m11.5 2.5 2 2-2 2M4.5 9.5l-2 2 2 2" />
        </svg>
        {loop === "one" && <span aria-hidden="true">1</span>}
      </button>
      <button
        className="text-button vr-button"
        aria-pressed={vrMode !== null}
        title={vrMode === null ? "Unwrap as a VR video (V)" : "Show the video as it is (V)"}
        onClick={onVr}
      >
        VR
      </button>
      {vrMode !== null && (
        <select
          className="vr-type"
          aria-label="VR type"
          title="Try another type if the picture looks wrong"
          value={vrMode}
          onChange={(event) => {
            onVrMode(event.target.value);
            onDone();
          }}
        >
          {Object.entries(VR_MODES).map(([key, { label }]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      )}
      <select
        aria-label="Seconds to jump"
        title="How far the Left and Right keys jump. J and L jump 30 seconds."
        value={seekStep}
        onChange={(event) => {
          onSeekStep(Number(event.target.value));
          onDone();
        }}
      >
        {SEEK_STEPS.map((value) => (
          <option key={value} value={value}>
            ±{value} s
          </option>
        ))}
      </select>
      <select
        aria-label="Speed"
        title="Speed ([ and ])"
        value={speed}
        onChange={(event) => {
          onSpeed(Number(event.target.value));
          onDone();
        }}
      >
        {SPEEDS.map((value) => (
          <option key={value} value={value}>
            {value}×
          </option>
        ))}
      </select>
    </div>
  );
}

function time(seconds: number): string {
  return formatDuration(seconds * 1000);
}

export function togglePlay(video: HTMLVideoElement) {
  // Rejects if it is paused again before it starts, which is fine.
  if (video.paused) video.play().catch(() => {});
  else video.pause();
}

export function toggleMute(video: HTMLVideoElement) {
  if (video.volume === 0) setVolume(video, 1);
  else video.muted = !video.muted;
}

export function setVolume(video: HTMLVideoElement, volume: number) {
  video.volume = Math.min(Math.max(volume, 0), 1);
  video.muted = false;
}

export function skip(video: HTMLVideoElement, seconds: number) {
  const end = Number.isFinite(video.duration) ? video.duration : 0;
  video.currentTime = Math.min(Math.max(video.currentTime + seconds, 0), end);
}
