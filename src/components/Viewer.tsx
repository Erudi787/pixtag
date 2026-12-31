import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from "react";
import {
  ArrowLeftIcon,
  CaretLeftIcon,
  CaretRightIcon,
  CornersInIcon,
  CornersOutIcon,
  InfoIcon,
  MinusIcon,
  PlusIcon,
  QueueIcon,
  TagIcon,
} from "@phosphor-icons/react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { flushSync } from "react-dom";
import { api, type Photo } from "../api";
import { InfoPanel } from "./InfoPanel";
import { PHOTO_SECONDS, PhotoControls } from "./PhotoControls";
import { QueuePanel } from "./QueuePanel";
import { formatDuration } from "../folders";
import { arrange, shuffledKeys, type Loop } from "../queue";
import { canResume, forget, remember, resumeTime } from "../resume";
import { entryKey } from "../selection";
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
const AUTOPLAY_KEY = "autoplay";
const PHOTO_SECONDS_KEY = "photoSeconds";
/** Moving the pointer less than this is a click, not a drag. */
const CLICK_PIXELS = 4;
/** Screen pixels per photo pixel. */
const MAX_ZOOM = 8;
/** How much a small photo is enlarged at most to fill the window. */
const MAX_ENLARGED = 3;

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
  /** The open folder's photos and videos, or what is in the playlist. */
  listed: Photo[];
  photo: Photo;
  /** The playlist that is playing, if any, and how it was started. */
  playlist: {
    name: string;
    shuffled: boolean;
    /** Whether to pass a first file that cannot be shown, rather than say so. */
    skip: boolean;
  } | null;
  /** Something to tell in passing. */
  notice: string | null;
  /** Names of the photo's tags. */
  tags: string[];
  /** Leaves the keyboard to a dialog in front. */
  paused: boolean;
  onTag: () => void;
  /** Offers to add the photo or video to a playlist. */
  onAdd: () => void;
  onShow: (photo: Photo) => void;
  onClose: () => void;
}

export function Viewer(props: Props) {
  const { listed, photo, playlist, notice, tags, paused, onTag, onAdd, onShow, onClose } = props;
  /** Keys in the order to play a shuffled playlist. */
  const [order, setOrder] = useState(() =>
    playlist?.shuffled ? shuffledKeys(listed, photo) : null,
  );
  const photos = useMemo(() => arrange(listed, order), [listed, order]);
  const index = photos.indexOf(photo);
  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState<Size>({ width: 0, height: 0 });
  /** Sizes of loaded photos, which beat the database if a file was edited since. */
  const [sizes, setSizes] = useState<Record<string, Size>>({});
  /** Null means fitted to the window. */
  const [view, setView] = useState<View | null>(null);
  /** Key of the photo that was reached, and not just passed. */
  const [settled, setSettled] = useState(entryKey(photo));
  const center = photos.findIndex((other) => entryKey(other) === settled);
  /** The video being shown, once it is on the page. */
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const [speed, setSpeed] = useState(1);
  /** How many seconds the arrow keys go back or forward. */
  const [seekStep, setSeekStep] = useState(savedSeekStep);
  /** By slide, whether to unwrap a video as VR, and how: a key of `VR_MODES`. */
  const [vrChoices, setVrChoices] = useState<Record<string, { on: boolean; mode: string }>>({});
  /** Where to look in a VR video. */
  const [look, setLook] = useState<Look>(AHEAD);
  const [loop, setLoop] = useState<Loop>("off");
  /** Whether to go on to the next video outside playlists. */
  const [autoplay, setAutoplay] = useState(() => localStorage.getItem(AUTOPLAY_KEY) === "on");
  /** Whether the photos of a playlist follow each other by themselves. */
  const [sliding, setSliding] = useState(true);
  const [photoSeconds, setPhotoSeconds] = useState(savedPhotoSeconds);
  /** Whether what is shown was reached without the user choosing it. */
  const automatic = useRef(playlist?.skip ?? false);
  /** Whether to start the video at the beginning, wherever it was left. */
  const fromStart = useRef(false);
  /** How many files in a row could not be shown. */
  const skipped = useRef(0);
  /** The video that continued where it was left, and at how many seconds. */
  const [resumed, setResumed] = useState<{ key: string; at: number } | null>(null);
  const [panel, setPanel] = useState<"info" | "queue" | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [idle, setIdle] = useState(false);

  const current = entryKey(photo);
  const size: Size | null =
    sizes[fileKey(photo)] ??
    (photo.width && photo.height ? { width: photo.width, height: photo.height } : null);
  /** Whether the bars lie over the photo or video, which then gets the whole window. */
  const floating = fullscreen || (size !== null && size.width > size.height);

  useEffect(() => root.current?.focus(), []);

  useEffect(() => {
    const element = stage.current!;
    const observer = new ResizeObserver(() =>
      // Before the next frame, or going on to a wide photo would show it jump.
      flushSync(() => setStageSize({ width: element.clientWidth, height: element.clientHeight })),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setSettled(current), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [current]);

  // Fullscreen belongs to the viewer, so leaving the viewer ends it.
  useEffect(() => {
    if (!fullscreen) return;
    const window = getCurrentWindow();
    void window.setFullscreen(true);
    return () => void window.setFullscreen(false);
  }, [fullscreen]);

  useEffect(() => {
    if (!floating) return;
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
  }, [floating]);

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

  useEffect(() => {
    if (video) video.loop = loop === "one";
  }, [video, loop]);

  /** Continues a video where it was left. Returns what to do once it is left again. */
  const continueVideo = useEffectEvent((video: HTMLVideoElement) => {
    const from = fromStart.current ? null : resumeTime(photo);
    const start = () => {
      if (from === null || !canResume(video, from)) return;
      video.currentTime = from;
      setResumed({ key: current, at: from });
    };
    const leave = () => remember(photo, video);
    if (video.readyState >= HTMLMediaElement.HAVE_METADATA) start();
    else video.addEventListener("loadedmetadata", start);
    video.addEventListener("pause", leave);
    // The window waits for this before it closes.
    const closing = getCurrentWindow().onCloseRequested(leave);
    return () => {
      video.removeEventListener("loadedmetadata", start);
      video.removeEventListener("pause", leave);
      void closing.then((stop) => stop());
      void leave();
    };
  });
  useEffect(() => (video ? continueVideo(video) : undefined), [video]);

  /** The scale at which one photo pixel is one screen pixel. */
  const actual = 1 / window.devicePixelRatio;
  // Small ones are enlarged to fill the window, but tiny photos would only be a blur.
  const fit = size
    ? Math.min(
        stageSize.width / size.width,
        stageSize.height / size.height,
        photo.video ? Infinity : actual * MAX_ENLARGED,
      )
    : actual;
  const closest = photo.video ? Math.max(fit, actual) * MAX_ZOOM : Math.max(fit, actual * MAX_ZOOM);
  /** Where a double click zooms to. */
  const closeUp = fit >= actual ? fit * 2 : actual;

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
    vrChoices[fileKey(photo)] ??
    (size && isMarkedVr(photo.name) ? { on: true, mode: guessMode(photo.name, size) } : null);
  const vr = video && vrChoice?.on ? VR_MODES[vrChoice.mode] : null;
  const aspect = stageSize.width / (stageSize.height || 1);

  const resetView = () => {
    setView(null);
    setLook(AHEAD);
  };
  const chooseVr = (on: boolean, mode: string) => {
    setVrChoices({ ...vrChoices, [fileKey(photo)]: { on, mode } });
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

  const show = (target: number, byItself = false) => {
    const next = photos[clamp(target, 0, photos.length - 1)];
    if (next === photo) return;
    automatic.current = byItself;
    if (!byItself) skipped.current = 0;
    // The same video again would otherwise continue where it is now.
    fromStart.current = byItself || next.id === photo.id;
    resetView();
    onShow(next);
  };
  /** The place before or after another, going around in a loop, or null at an end. */
  const beside = (from: number, direction: 1 | -1) => {
    const to = from + direction;
    if (photos[to]) return to;
    return loop === "all" && photos.length > 1 ? (to < 0 ? photos.length - 1 : 0) : null;
  };
  const step = (direction: 1 | -1) => show(beside(index, direction) ?? index);

  /** Goes on to what is next in a playlist, or to the next video in a folder. */
  const advance = () => {
    const passes = (at: number) => !playlist && !photos[at].video;
    let next = beside(index, 1);
    while (next !== null && next !== index && passes(next)) next = beside(next, 1);
    if (next !== null && next !== index) return show(next, true);
    // The only video, in a loop.
    if (loop === "all" && video) {
      video.currentTime = 0;
      void video.play().catch(() => {});
    }
  };
  const onEnded = () => (playlist || autoplay) && advance();
  const onFail = () => {
    // Stops once nothing in the list could play.
    if (!automatic.current || ++skipped.current >= photos.length) return;
    advance();
  };

  const showsSlides = playlist !== null && !photo.video;
  const toggleSlides = () => {
    // Playing from the end starts over.
    if (!sliding && beside(index, 1) === null) show(0, true);
    setSliding(!sliding);
  };
  const endSlide = useEffectEvent(() => {
    if (beside(index, 1) === null) setSliding(false);
    else advance();
  });
  // Someone who zooms in is still looking.
  const timed =
    showsSlides && sliding && !paused && !zoomed && loop !== "one" && settled === current;
  useEffect(() => {
    if (!timed) return;
    const timer = setTimeout(endSlide, photoSeconds * 1000);
    return () => clearTimeout(timer);
  }, [timed, current, photoSeconds]);

  const cycleLoop = () =>
    setLoop(loop === "one" ? "off" : loop === "off" && playlist ? "all" : "one");
  const toggleShuffle = () => setOrder(order ? null : shuffledKeys(listed, photo));
  const togglePanel = (which: "info" | "queue") => setPanel(panel === which ? null : which);

  const fromCenter = (event: { clientX: number; clientY: number }) => {
    const box = stage.current!.getBoundingClientRect();
    return [
      event.clientX - box.left - box.width / 2,
      event.clientY - box.top - box.height / 2,
    ] as const;
  };

  /** The slide on which the key that is down now was pressed. */
  const pressedOn = useRef<string | null>(null);
  const goBack = () => (fullscreen ? setFullscreen(false) : onClose());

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
      if (!photo.video || failed) return step(direction);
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
      : showsSlides
        ? {
            " ": () => !event.repeat && toggleSlides(),
            k: () => !event.repeat && toggleSlides(),
          }
        : {};
    const actions: Record<string, () => void> = {
      ...videoActions,
      ArrowLeft: () => arrow(-1),
      ArrowRight: () => arrow(1),
      p: () => step(-1),
      n: () => step(1),
      Home: () => show(0),
      End: () => show(photos.length - 1),
      "+": () => zoom((s) => s * ZOOM_STEP),
      "=": () => zoom((s) => s * ZOOM_STEP),
      "-": () => zoom((s) => s / ZOOM_STEP),
      "0": resetView,
      "1": () => (vr ? resetView() : zoom(() => actual)),
      i: () => togglePanel("info"),
      a: onAdd,
      ...((photo.video || playlist) && { r: () => !event.repeat && cycleLoop() }),
      ...(playlist && {
        q: () => togglePanel("queue"),
        s: () => !event.repeat && toggleShuffle(),
      }),
      t: onTag,
      f: () => !event.repeat && setFullscreen(!fullscreen),
      F11: () => !event.repeat && setFullscreen(!fullscreen),
      Escape: goBack,
      Backspace: () => !event.repeat && goBack(),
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
  // The shown one goes first, as moving a video on the page would pause it.
  const slides = [...new Set([index, center - 1, center, center + 1])].filter((i) => photos[i]);
  const before = beside(index, -1);
  const after = beside(index, 1);

  /** After a click on a button, Space should pause the video, not press it again. */
  const takeKeysBack = (event: MouseEvent) => {
    const clicked = event.detail > 0 && (event.target as Element).closest("button");
    if (clicked) root.current?.focus();
  };

  return (
    <div
      className="viewer"
      data-floating={floating || undefined}
      data-idle={idle || undefined}
      ref={root}
      role="dialog"
      aria-modal="true"
      aria-label={photo.name}
      tabIndex={-1}
    >
      <div className="viewer-bar" onClick={takeKeysBack}>
        <button title="Back (Esc or Backspace)" onClick={onClose}>
          <ArrowLeftIcon />
          Back
        </button>
        <h2 title={photo.path}>{photo.name}</h2>
        <span className="position" title={playlist?.name}>
          {playlist && <span>{playlist.name}: </span>}
          {(index + 1).toLocaleString()} of {photos.length.toLocaleString()}
        </span>
        <span className="zoom">
          <button aria-label="Zoom out" onClick={() => zoom((s) => s / ZOOM_STEP)}>
            <MinusIcon />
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
            <PlusIcon />
          </button>
        </span>
        <button title={tags.join(", ") || "Add tags (T)"} onClick={onTag}>
          <TagIcon />
          Tags{tags.length > 0 && ` (${tags.length})`}
        </button>
        <button title="Add to a playlist (A)" onClick={onAdd}>
          <PlusIcon />
          Playlist
        </button>
        {playlist && (
          <button
            aria-pressed={panel === "queue"}
            title="What plays next (Q)"
            onClick={() => togglePanel("queue")}
          >
            <QueueIcon />
            Queue
          </button>
        )}
        <button
          aria-pressed={panel === "info"}
          title="Info (I)"
          onClick={() => togglePanel("info")}
        >
          <InfoIcon />
          Info
        </button>
        <button
          aria-pressed={fullscreen}
          title="Full screen (F)"
          onClick={() => setFullscreen(!fullscreen)}
        >
          {fullscreen ? <CornersInIcon /> : <CornersOutIcon />}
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
              onSize={(loaded) => {
                skipped.current = 0;
                setSizes((s) => ({ ...s, [fileKey(photos[i])]: loaded }));
              }}
              onEnded={onEnded}
              onFail={onFail}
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
          {before !== null && (
            <Step label="Previous (P)" side="left" onClick={() => show(before)} />
          )}
          {after !== null && <Step label="Next (N)" side="right" onClick={() => show(after)} />}
        </div>
        {panel === "info" && <InfoPanel photo={photo} size={size} tags={tags} />}
        {panel === "queue" && playlist && (
          <QueuePanel
            name={playlist.name}
            items={photos}
            index={index}
            onShow={(target) => {
              show(target);
              root.current?.focus();
            }}
          />
        )}
        {notice ? (
          <p className="toast" role="status" key={notice}>
            {notice}
          </p>
        ) : (
          resumed?.key === current &&
          video && (
            <p className="toast" role="status" key={`${resumed.key} ${resumed.at}`}>
              Continued at {formatDuration(resumed.at * 1000)}
              <button
                onClick={() => {
                  video.currentTime = 0;
                  void forget(photo);
                  setResumed(null);
                  root.current?.focus();
                }}
              >
                Start over
              </button>
            </p>
          )
        )}
      </div>
      {video && (
        <VideoControls
          onClick={takeKeysBack}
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
          loop={loop}
          onLoop={cycleLoop}
          shuffled={playlist && order !== null}
          onShuffle={toggleShuffle}
          autoplay={playlist ? null : autoplay}
          onAutoplay={() => {
            setAutoplay(!autoplay);
            localStorage.setItem(AUTOPLAY_KEY, autoplay ? "off" : "on");
          }}
          onDone={() => root.current?.focus()}
        />
      )}
      {showsSlides && (
        <PhotoControls
          onClick={takeKeysBack}
          playing={sliding}
          onPlay={toggleSlides}
          seconds={photoSeconds}
          onSeconds={(seconds) => {
            setPhotoSeconds(seconds);
            localStorage.setItem(PHOTO_SECONDS_KEY, String(seconds));
          }}
          loop={loop}
          onLoop={cycleLoop}
          shuffled={order !== null}
          onShuffle={toggleShuffle}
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
  onEnded: () => void;
  /** Called when it is shown but cannot be opened. */
  onFail: () => void;
}

function Slide(props: SlideProps) {
  const { photo, active, full, size, view, onSize, onVideo, onEnded } = props;
  const [state, setState] = useState<"loading" | "loaded" | "failed">("loading");
  const failed = active && state === "failed";
  const onFail = useEffectEvent(props.onFail);
  useEffect(() => {
    if (failed) onFail();
  }, [failed]);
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
          onEnded={onEnded}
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
      {props.side === "left" ? <CaretLeftIcon size={20} /> : <CaretRightIcon size={20} />}
    </button>
  );
}

function savedSeekStep(): number {
  const saved = Number(localStorage.getItem(SEEK_KEY));
  return SEEK_STEPS.includes(saved) ? saved : 10;
}

function savedPhotoSeconds(): number {
  const saved = Number(localStorage.getItem(PHOTO_SECONDS_KEY));
  return PHOTO_SECONDS.includes(saved) ? saved : 5;
}

/** Includes the hash, so a photo edited since is loaded again. */
function fileKey(photo: Photo): string {
  return `${photo.id}-${photo.hash}`;
}

/** Also tells apart two of the same file in a playlist. */
function slideKey(photo: Photo): string {
  return `${entryKey(photo)}-${photo.hash}`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}
