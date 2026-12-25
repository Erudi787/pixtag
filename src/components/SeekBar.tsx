import { useRef, useState, type PointerEvent } from "react";
import { formatDuration } from "../folders";
import type { Look, VrMode } from "../vr";
import { VrView } from "./VrView";

/** The preview fits in this, in CSS pixels. */
const MAX_WIDTH = 208;
const MAX_HEIGHT = 140;
/** The round handle of a slider. Its centre stays half of this away from both ends. */
const HANDLE = 16;

interface Props {
  video: HTMLVideoElement;
  /** How to unwrap the preview, if the video is shown as VR. */
  vr: VrMode | null;
  look: Look;
  onDone: () => void;
}

/** Shows and changes the position, with a preview of what is under the pointer. */
export function SeekBar({ video, vr, look, onDone }: Props) {
  const duration = Number.isFinite(video.duration) ? video.duration : 0;
  const position = `${time(video.currentTime)} of ${time(duration)}`;
  const [hover, setHover] = useState<{ x: number; width: number } | null>(null);
  /** The preview loads on first use, and then stays ready. */
  const [used, setUsed] = useState(false);
  const [preview, setPreview] = useState<HTMLVideoElement | null>(null);
  /** Whether the preview still shows an earlier time. */
  const [late, setLate] = useState(true);
  const wanted = useRef(0);
  const requested = useRef<number | null>(null);

  /** Goes to the latest wanted time. While one seek is under way, others wait for it. */
  const seekPreview = () => {
    if (!preview || preview.seeking || preview.readyState < HTMLMediaElement.HAVE_METADATA) return;
    if (requested.current === wanted.current) return;
    requested.current = wanted.current;
    setLate(true);
    preview.currentTime = wanted.current;
  };

  const timeAt = ({ x, width }: { x: number; width: number }) =>
    Math.min(Math.max((x - HANDLE / 2) / (width - HANDLE), 0), 1) * duration;
  const point = (event: PointerEvent) => {
    const box = event.currentTarget.getBoundingClientRect();
    const next = { x: event.clientX - box.left, width: box.width };
    wanted.current = timeAt(next);
    setHover(next);
    setUsed(true);
    seekPreview();
  };

  const shape = vr ? 16 / 9 : video.videoWidth / video.videoHeight || 16 / 9;
  const width = Math.round(Math.min(MAX_WIDTH, MAX_HEIGHT * shape));
  const height = Math.round(width / shape);

  return (
    <div
      className="seek"
      onPointerMove={point}
      onPointerLeave={() => setHover(null)}
      onPointerUp={onDone}
    >
      <input
        type="range"
        min={0}
        max={duration || 1}
        step="any"
        value={video.currentTime}
        aria-label="Position"
        aria-valuetext={position}
        onChange={(event) => {
          video.currentTime = Number(event.target.value);
        }}
      />
      {used && duration > 0 && (
        <div
          className="seek-preview"
          aria-hidden="true"
          hidden={!hover}
          style={{
            width,
            left: hover
              ? Math.min(Math.max(hover.x - width / 2, 0), Math.max(hover.width - width, 0))
              : 0,
          }}
        >
          <div data-late={late || undefined} style={{ height }}>
            <video
              ref={setPreview}
              src={video.src}
              crossOrigin="anonymous"
              muted
              preload="auto"
              data-covered={vr ? true : undefined}
              onLoadedMetadata={seekPreview}
              onSeeked={() => {
                setLate(false);
                seekPreview();
              }}
            />
            {vr && preview && (
              <VrView video={preview} mode={vr} look={look} width={width} height={height} />
            )}
          </div>
          <span>{hover && time(timeAt(hover))}</span>
        </div>
      )}
    </div>
  );
}

function time(seconds: number): string {
  return formatDuration(seconds * 1000);
}
