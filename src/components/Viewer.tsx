import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, type Photo } from "../api";
import { InfoPanel } from "./InfoPanel";
import { AHEAD, guessMode, isMarkedVr, keepInView, VR_MODES, withZoom, type Look } from "../vr";
import {
  SEEK_STEPS,
  setVolume,
  skip,
  SPEEDS,
  toggleMute,
  togglePlay,
  VideoControls,
} from "./VideoControls";
import { VrView } from "./VrView";

/** Wait before loading full photos, so holding an arrow key stays fast. */
const SETTLE_MS = 100;
const HIDE_CONTROLS_MS = 2500;
const ZOOM_STEP = 1.25;
/** How far J and L go, whatever is chosen for the arrow keys. */
const LONG_SEEK = 30;
const SEEK_KEY = "seekSeconds";
const VOLUME_KEY = "volume";
/** Moving the pointer less than this is a click, not a drag. */
const CLICK_PIXELS = 4;
/** Screen pixels per photo pixel. */
const MAX_ZOOM = 8;

interface Size {
  width: number;
  height: number;
}

/** `scale` is CSS pixels per photo pixel; `x` and `y` move the photo off centre. */
interface View {
  scale: number;
  x: number;
  y: number;
}

interface Props {
  photos: Photo[];
  index: number;
  /** Names of the photo's tags. */
  tags: string[];
  /** Leaves the keyboard to a dialog in front. */
  paused: boolean;
  onTag: () => void;
  onShow: (photo: Photo) => void;
  onClose: () => void;
}

export function Viewer({ photos, index, tags, paused, onTag, onShow, onClose }: Props) {
  const photo = photos[index];
  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState<Size>({ width: 0, height: 0 });
  /** Sizes of loaded photos, which beat the database if a file was edited since. */
  const [sizes, setSizes] = useState<Record<string, Size>>({});
  /** Null means fitted to the window. */
  const [view, setView] = useState<View | null>(null);
  const [center, setCenter] = useState(index);
  /** The video being shown, once it is on the page. */
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const [speed, setSpeed] = useState(1);
  /** How many seconds the arrow keys go back or forward. */
  const [seekStep, setSeekStep] = useState(savedSeekStep);
  /** By slide, whether to unwrap a video as VR, and how: a key of `VR_MODES`. */
  const [vrChoices, setVrChoices] = useState<Record<string, { on: boolean; mode: string }>>({});
  /** Where to look in a VR video. */
  const [look, setLook] = useState<Look>(AHEAD);
  const [info, setInfo] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [idle, setIdle] = useState(false);

  useEffect(() => root.current?.focus(), []);

  useEffect(() => {
    const element = stage.current!;
    const observer = new ResizeObserver(() =>
      setStageSize({ width: element.clientWidth, height: element.clientHeight }),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setCenter(index), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [index]);

  // Fullscreen belongs to the viewer, so leaving the viewer ends it.
  useEffect(() => {
    if (!fullscreen) return;
    const window = getCurrentWindow();
    void window.setFullscreen(true);
    return () => void window.setFullscreen(false);
  }, [fullscreen]);

  useEffect(() => {
    if (!fullscreen) return;
    let timer: ReturnType<typeof setTimeout>;
    const wake = () => {
      setIdle(false);
      clearTimeout(timer);
      timer = setTimeout(() => {
        // A pointer resting on the controls is about to use them.
        const using = root.current?.querySelector(":is(.viewer-bar, .video-controls):hover");
        setIdle(!using);
      }, HIDE_CONTROLS_MS);
    };
    wake();
    window.addEventListener("pointermove", wake);
    return () => {
      window.removeEventListener("pointermove", wake);
      clearTimeout(timer);
      setIdle(false);
    };
  }, [fullscreen]);

  useEffect(() => {
    if (!video) return;
    // The default is what the speed returns to when a video loads.
    video.defaultPlaybackRate = speed;
    video.playbackRate = speed;
  }, [video, speed]);

  useEffect(() => {
    if (!video) return;
    const saved = localStorage.getItem(VOLUME_KEY);
    if (saved !== null) setVolume(video, Number(saved));
    const save = () => localStorage.setItem(VOLUME_KEY, String(video.muted ? 0 : video.volume));
    video.addEventListener("volumechange", save);
    return () => video.removeEventListener("volumechange", save);
  }, [video]);

  const size: Size | null =
    sizes[slideKey(photo)] ??
    (photo.width && photo.height ? { width: photo.width, height: photo.height } : null);
  /** The scale at which one photo pixel is one screen pixel. */
  const actual = 1 / window.devicePixelRatio;
  // Unlike small photos, small videos are enlarged to fill the window.
  const fit = size
    ? Math.min(
        stageSize.width / size.width,
        stageSize.height / size.height,
        photo.video ? Infinity : actual,
      )
    : actual;
  const closest = photo.video ? Math.max(fit, actual) * MAX_ZOOM : Math.max(fit, actual * MAX_ZOOM);
  /** Where a double click zooms to. */
  const closeUp = photo.video && fit >= actual ? fit * 2 : actual;

  const keepInside = (v: View): View => {
    const limit = (photo: number, stage: number) => Math.max(0, (photo * v.scale - stage) / 2);
    const x = limit(size?.width ?? 0, stageSize.width);
    const y = limit(size?.height ?? 0, stageSize.height);
    return { ...v, x: clamp(v.x, -x, x), y: clamp(v.y, -y, y) };
  };
  const settle = (v: View | null) => (v && v.scale > fit * 1.001 ? keepInside(v) : null);
  const zoomed = settle(view);
  const shown = zoomed ?? { scale: fit, x: 0, y: 0 };

  const vrChoice =
    vrChoices[slideKey(photo)] ??
    (size && isMarkedVr(photo.name) ? { on: true, mode: guessMode(photo.name, size) } : null);
  const vr = video && vrChoice?.on ? VR_MODES[vrChoice.mode] : null;
  const aspect = stageSize.width / (stageSize.height || 1);

  const resetView = () => {
    setView(null);
    setLook(AHEAD);
  };
  const chooseVr = (on: boolean, mode: string) => {
    setVrChoices({ ...vrChoices, [slideKey(photo)]: { on, mode } });
    resetView();
  };
  const toggleVr = () => {
    if (!video?.videoWidth) return;
    const loaded = { width: video.videoWidth, height: video.videoHeight };
    chooseVr(!vr, vrChoice?.mode ?? guessMode(photo.name, loaded, video));
  };

  /** Zooms while keeping the point `x`, `y` (from the centre of the stage) still. */
  const zoom = (change: (scale: number) => number, x = 0, y = 0) => {
    if (vr) {
      setLook((from) => keepInView(withZoom(from, change(AHEAD.fov / from.fov)), vr.span, aspect));
      return;
    }
    setView((previous) => {
      const from = settle(previous) ?? { scale: fit, x: 0, y: 0 };
      const scale = clamp(change(from.scale), fit, closest);
      const ratio = scale / from.scale;
      return settle({ scale, x: x - (x - from.x) * ratio, y: y - (y - from.y) * ratio });
    });
  };

  const isZoomed = vr ? look.fov !== AHEAD.fov : zoomed !== null;
  const toggleZoom = (x = 0, y = 0) =>
    isZoomed ? resetView() : zoom(() => (vr ? 2 : closeUp), x, y);

  const show = (target: number) => {
    const next = photos[clamp(target, 0, photos.length - 1)];
    if (next === photo) return;
    resetView();
    onShow(next);
  };

  const fromCenter = (event: { clientX: number; clientY: number }) => {
    const box = stage.current!.getBoundingClientRect();
    return [
      event.clientX - box.left - box.width / 2,
      event.clientY - box.top - box.height / 2,
    ] as const;
  };

  /** The slide on which the key that is down now was pressed. */
  const pressedOn = useRef<string | null>(null);
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (!event.repeat) pressedOn.current = slideKey(photo);
    if (paused || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as Element;
    // What was reached with Tab keeps the keys that it uses itself.
    if (target.matches("input, select") && /^(Arrow.*|Home|End|Page.*|.)$/.test(event.key)) return;
    if (target.matches("button:focus-visible") && event.key === " ") return;
    const changeSpeed = (step: number) =>
      setSpeed(SPEEDS[clamp(SPEEDS.indexOf(speed) + step, 0, SPEEDS.length - 1)]);
    /** Left and Right seek in videos, and step through photos. */
    const arrow = (direction: 1 | -1) => {
      // There is nothing to seek in a video that cannot play.
      const failed = photo.video && !video && index === center;
      if (!photo.video || failed) return show(index + direction);
      // Holding the key to pass photos stops at a video, rather than winding it.
      if (video && pressedOn.current === slideKey(photo)) skip(video, direction * seekStep);
    };
    const videoActions: Record<string, () => void> = video
      ? {
          " ": () => !event.repeat && togglePlay(video),
          k: () => !event.repeat && togglePlay(video),
          j: () => skip(video, -LONG_SEEK),
          l: () => skip(video, LONG_SEEK),
          m: () => !event.repeat && toggleMute(video),
          ArrowUp: () => setVolume(video, video.volume + 0.1),
          ArrowDown: () => setVolume(video, video.volume - 0.1),
          v: () => !event.repeat && toggleVr(),
          "[": () => changeSpeed(-1),
          "]": () => changeSpeed(1),
          "<": () => changeSpeed(-1),
          ">": () => changeSpeed(1),
        }
      : {};
    const actions: Record<string, () => void> = {
      ...videoActions,
      ArrowLeft: () => arrow(-1),
      ArrowRight: () => arrow(1),
      p: () => show(index - 1),
      n: () => show(index + 1),
      Home: () => show(0),
      End: () => show(photos.length - 1),
      "+": () => zoom((s) => s * ZOOM_STEP),
      "=": () => zoom((s) => s * ZOOM_STEP),
      "-": () => zoom((s) => s / ZOOM_STEP),
      "0": resetView,
      "1": () => (vr ? resetView() : zoom(() => actual)),
      i: () => setInfo(!info),
      t: onTag,
      f: () => !event.repeat && setFullscreen(!fullscreen),
      F11: () => !event.repeat && setFullscreen(!fullscreen),
      Escape: () => (fullscreen ? setFullscreen(false) : onClose()),
    };
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const action = actions[key];
    if (!action) return;
    event.preventDefault();
    action();
  });

  const onWheel = useEffectEvent((event: WheelEvent) => {
    event.preventDefault();
    const pixels = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 33 : 1;
    // Trackpad pinches arrive as small wheel steps with Ctrl held.
    const speed = event.ctrlKey ? 0.01 : 0.002;
    zoom((s) => s * Math.exp(-event.deltaY * pixels * speed), ...fromCenter(event));
  });

  useEffect(() => {
    const element = stage.current!;
    const key = (event: KeyboardEvent) => onKeyDown(event);
    // React listens for wheel events passively, which cannot stop scrolling.
    const wheel = (event: WheelEvent) => onWheel(event);
    window.addEventListener("keydown", key);
    element.addEventListener("wheel", wheel, { passive: false });
    return () => {
      window.removeEventListener("keydown", key);
      element.removeEventListener("wheel", wheel);
    };
  }, []);

  /** Where the photo would be if the pointer were at 0, 0, or where a VR drag began. */
  const drag = useRef<{ x: number; y: number; look?: Look } | null>(null);
  /** Where the pointer was last pressed. */
  const press = useRef({ x: 0, y: 0 });
  const startDrag = (event: PointerEvent) => {
    press.current = { x: event.clientX, y: event.clientY };
    if (event.button !== 0 || !(vr || zoomed)) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = vr
      ? { ...press.current, look }
      : { x: event.clientX - zoomed!.x, y: event.clientY - zoomed!.y };
  };
  const moveDrag = (event: PointerEvent) => {
    const start = drag.current;
    if (start?.look && vr) {
      // What is under the pointer moves along with it.
      const degrees = look.fov / stageSize.height;
      const yaw = start.look.yaw - (event.clientX - start.x) * degrees;
      const pitch = start.look.pitch + (event.clientY - start.y) * degrees;
      setLook(keepInView({ ...look, yaw, pitch }, vr.span, aspect));
      return;
    }
    if (!start || start.look || !zoomed) return;
    setView(keepInside({ ...zoomed, x: event.clientX - start.x, y: event.clientY - start.y }));
  };
  const endDrag = () => {
    drag.current = null;
  };

  const clickStage = (event: MouseEvent) => {
    const { x, y } = press.current;
    const moved = Math.hypot(event.clientX - x, event.clientY - y);
    const onButton = (event.target as Element).closest("button");
    if (video && !onButton && moved < CLICK_PIXELS) togglePlay(video);
  };

  // The neighbours are loaded too, so stepping through photos is instant.
  const slides = [...new Set([center - 1, center, center + 1, index])].filter((i) => photos[i]);

  return (
    <div
      className="viewer"
      data-fullscreen={fullscreen || undefined}
      data-idle={idle || undefined}
      ref={root}
      role="dialog"
      aria-modal="true"
      aria-label={photo.name}
      tabIndex={-1}
    >
      <div className="viewer-bar">
        <button onClick={onClose}>Back</button>
        <h2 title={photo.path}>{photo.name}</h2>
        <span className="position">
          {(index + 1).toLocaleString()} of {photos.length.toLocaleString()}
        </span>
        <span className="zoom">
          <button aria-label="Zoom out" onClick={() => zoom((s) => s / ZOOM_STEP)}>
            −
          </button>
          <button
            title={
              isZoomed
                ? vr
                  ? "Reset the view"
                  : "Fit to window"
                : closeUp === actual && !vr
                  ? "Show at actual size"
                  : "Zoom in"
            }
            onClick={() => toggleZoom()}
          >
            {Math.round((vr ? AHEAD.fov / look.fov : shown.scale / actual) * 100)}%
          </button>
          <button aria-label="Zoom in" onClick={() => zoom((s) => s * ZOOM_STEP)}>
            +
          </button>
        </span>
        <button title={tags.join(", ") || "Add tags (T)"} onClick={onTag}>
          Tags{tags.length > 0 && ` (${tags.length})`}
        </button>
        <button aria-pressed={info} title="Info (I)" onClick={() => setInfo(!info)}>
          Info
        </button>
        <button
          aria-pressed={fullscreen}
          title="Full screen (F)"
          onClick={() => setFullscreen(!fullscreen)}
        >
          Full screen
        </button>
      </div>
      <div className="viewer-body">
        <div
          className="stage"
          data-zoomed={vr || zoomed ? true : undefined}
          data-vr={vr ? true : undefined}
          ref={stage}
          onPointerDown={startDrag}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onClick={clickStage}
          onDoubleClick={(event) => toggleZoom(...fromCenter(event))}
        >
          {slides.map((i) => (
            <Slide
              key={slideKey(photos[i])}
              photo={photos[i]}
              active={i === index}
              // Of videos, only the one being watched.
              full={photos[i].video ? i === index && i === center : Math.abs(i - center) <= 1}
              size={i === index ? size : null}
              view={shown}
              onVideo={setVideo}
              onSize={(loaded) => setSizes((s) => ({ ...s, [slideKey(photos[i])]: loaded }))}
            />
          ))}
          {vr && (
            <VrView
              video={video!}
              mode={vr}
              look={look}
              width={stageSize.width}
              height={stageSize.height}
            />
          )}
          {index > 0 && <Step label="Previous (P)" side="left" onClick={() => show(index - 1)} />}
          {index < photos.length - 1 && (
            <Step label="Next (N)" side="right" onClick={() => show(index + 1)} />
          )}
        </div>
        {info && <InfoPanel photo={photo} size={size} tags={tags} />}
      </div>
      {video && (
        <VideoControls
          video={video}
          speed={speed}
          onSpeed={setSpeed}
          seekStep={seekStep}
          onSeekStep={(seconds) => {
            setSeekStep(seconds);
            localStorage.setItem(SEEK_KEY, String(seconds));
          }}
          vrMode={vr ? vrChoice!.mode : null}
          look={look}
          onVr={toggleVr}
          onVrMode={(mode) => chooseVr(true, mode)}
          onDone={() => root.current?.focus()}
        />
      )}
    </div>
  );
}

interface SlideProps {
  photo: Photo;
  active: boolean;
  /** Whether to load the full photo or video, rather than only show its thumbnail. */
  full: boolean;
  size: Size | null;
  view: View;
  onSize: (size: Size) => void;
  /** Receives the video while it is on the page. */
  onVideo: (video: HTMLVideoElement | null) => void;
}

function Slide({ photo, active, full, size, view, onSize, onVideo }: SlideProps) {
  const [state, setState] = useState<"loading" | "loaded" | "failed">("loading");
  const source = `${convertFileSrc(String(photo.id), "photo")}?v=${photo.hash}`;
  if (state === "failed" && photo.video) return <VideoError photo={photo} hidden={!active} />;
  if (state === "failed") {
    return (
      <p className="slide-error" role="alert" hidden={!active}>
        Can't open this photo. It may be damaged, or moved since the last scan.
      </p>
    );
  }
  return (
    <div
      className="slide"
      hidden={!active}
      style={{
        width: size?.width,
        height: size?.height,
        transform: `translate(-50%, -50%) translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
      }}
    >
      {photo.thumb && (state === "loading" || !full) && (
        <img src={convertFileSrc(photo.thumb)} alt="" draggable={false} />
      )}
      {full && photo.video && (
        <video
          ref={onVideo}
          src={source}
          aria-label={photo.name}
          autoPlay
          // Lets the VR view read the picture.
          crossOrigin="anonymous"
          disablePictureInPicture
          // Also when coming back to a video that was loaded before.
          onLoadStart={() => setState("loading")}
          onLoadedData={({ currentTarget: { videoWidth, videoHeight } }) => {
            // Without a decoder for the picture, only the sound would play.
            if (videoWidth === 0) return setState("failed");
            onSize({ width: videoWidth, height: videoHeight });
            setState("loaded");
          }}
          onError={() => setState("failed")}
        />
      )}
      {full && !photo.video && (
        <img
          src={source}
          alt={photo.name}
          draggable={false}
          onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => {
            onSize({ width: naturalWidth, height: naturalHeight });
            setState("loaded");
          }}
          onError={() => setState("failed")}
        />
      )}
    </div>
  );
}

function VideoError({ photo, hidden }: { photo: Photo; hidden: boolean }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="slide-error" role="alert" hidden={hidden}>
      <p>pixtag can't play this video. Another program on your PC may be able to.</p>
      <button
        onClick={() => {
          setError(null);
          api.openInDefaultApp(photo.id).catch((e) => setError(String(e)));
        }}
      >
        Open in default player
      </button>
      {error && <p>{error}</p>}
    </div>
  );
}

function Step(props: { label: string; side: "left" | "right"; onClick: () => void }) {
  return (
    <button
      className="step"
      data-side={props.side}
      aria-label={props.label}
      title={props.label}
      onClick={props.onClick}
      // Quick clicks step twice; they are not a double click on the photo.
      onDoubleClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <svg viewBox="0 0 10 16" aria-hidden="true">
        <path d={props.side === "left" ? "M8 2 2 8l6 6" : "M2 2l6 6-6 6"} />
      </svg>
    </button>
  );
}

function savedSeekStep(): number {
  const saved = Number(localStorage.getItem(SEEK_KEY));
  return SEEK_STEPS.includes(saved) ? saved : 10;
}

/** Includes the hash, so a photo edited since is loaded again. */
function slideKey(photo: Photo): string {
  return `${photo.id}-${photo.hash}`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}
