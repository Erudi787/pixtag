/** How a VR video stores its picture: the angle it covers, and where each eye's picture is. */
export interface VrMode {
  span: 180 | 360;
  /** One picture for both eyes, or one per eye: left and right, or top and bottom. */
  layout: "mono" | "lr" | "tb";
}

/** In degrees. `fov` is the height of the view; `yaw` turns right and `pitch` up. */
export interface Look {
  yaw: number;
  pitch: number;
  fov: number;
}

interface Size {
  width: number;
  height: number;
}

/** The likeliest come first, which decides between modes that fit a video equally well. */
export const VR_MODES: Record<string, VrMode & { label: string }> = {
  "180-lr": { span: 180, layout: "lr", label: "180° side by side" },
  "360-tb": { span: 360, layout: "tb", label: "360° top and bottom" },
  "360-mono": { span: 360, layout: "mono", label: "360°" },
  "180-mono": { span: 180, layout: "mono", label: "180°" },
  "180-tb": { span: 180, layout: "tb", label: "180° top and bottom" },
  "360-lr": { span: 360, layout: "lr", label: "360° side by side" },
};

export const AHEAD: Look = { yaw: 0, pitch: 0, fov: 75 };
const MIN_FOV = 15;
const MAX_FOV = 110;

/** Zooms so that things look `scale` times as large as they do at first. */
export function withZoom(look: Look, scale: number): Look {
  return { ...look, fov: Math.min(Math.max(AHEAD.fov / scale, MIN_FOV), MAX_FOV) };
}

/** Keeps the view within what the video covers. `aspect` is width by height. */
export function keepInView(look: Look, span: VrMode["span"], aspect: number): Look {
  if (span === 360) {
    const yaw = ((((look.yaw + 180) % 360) + 360) % 360) - 180;
    return { ...look, yaw, pitch: limit(look.pitch, 90) };
  }
  const half = (look.fov * Math.PI) / 360;
  const width = (Math.atan(Math.tan(half) * aspect) * 360) / Math.PI;
  return {
    ...look,
    yaw: limit(look.yaw, 90 - width / 2),
    pitch: limit(look.pitch, 90 - look.fov / 2),
  };
}

function limit(value: number, most: number): number {
  return Math.min(Math.max(value, -most), most);
}

/** What a file name says, such as `trip_180_LR.mp4`. Many VR players go by these marks. */
function marks(name: string) {
  const words = name
    .toLowerCase()
    .replace(/\.[^.]*$/, "")
    .split(/[^a-z0-9]+/);
  const found: Partial<VrMode> & { vr: boolean } = { vr: false };
  for (const word of words) {
    const match =
      /^(vr)?(180|360)?(?:x180)?(vr)?(?:[hf]?(sbs|lr|rl|3dh)|(tb|bt|ou|3dv)|(mono))?$/.exec(word);
    if (!word || !match) continue;
    const [, before, span, after, sides, stacked, mono] = match;
    if (before || after) found.vr = true;
    if (span) found.span = span === "180" ? 180 : 360;
    if (sides) found.layout = "lr";
    if (stacked) found.layout = "tb";
    if (mono) found.layout = "mono";
  }
  return found;
}

/**
 * Whether a file name marks a VR video. A lone 180 or 360 does not, as it is
 * often a date, a count or the resolution.
 */
export function isMarkedVr(name: string): boolean {
  const { span, layout, vr } = marks(name);
  return span !== undefined && (layout !== undefined || vr);
}

/** The best guess at how a VR video is stored, as a key of `VR_MODES`. */
export function guessMode(name: string, size: Size, video?: HTMLVideoElement): string {
  const { span, layout = video && compareHalves(video) } = marks(name);
  const shape = size.width / size.height;
  let best = { key: "180-lr", distance: Infinity };
  for (const [key, mode] of Object.entries(VR_MODES)) {
    if ((span && mode.span !== span) || (layout && mode.layout !== layout)) continue;
    const eye = mode.span / 180;
    const expected = mode.layout === "lr" ? eye * 2 : mode.layout === "tb" ? eye / 2 : eye;
    const distance = Math.abs(Math.log(shape / expected));
    if (distance < best.distance - 0.01) best = { key, distance };
  }
  return best.key;
}

const SAMPLE = 64;
/** How alike the two halves are when they show the same scene, from -1 to 1. */
const ALIKE = 0.5;

/** Tells whether the current frame holds two views of one scene, if there is enough to see. */
function compareHalves(video: HTMLVideoElement): VrMode["layout"] | undefined {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SAMPLE;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.drawImage(video, 0, 0, SAMPLE, SAMPLE);
  const { data } = context.getImageData(0, 0, SAMPLE, SAMPLE);
  const light = (x: number, y: number) => {
    const i = (y * SAMPLE + x) * 4;
    return data[i] + data[i + 1] + data[i + 2];
  };
  const lr = likeness(light);
  const tb = likeness((x, y) => light(y, x));
  if (lr === undefined || tb === undefined) return undefined;
  if (Math.max(lr, tb) < ALIKE) return "mono";
  return lr > tb ? "lr" : "tb";
}

/** Correlates the left half with the right half. */
function likeness(light: (x: number, y: number) => number): number | undefined {
  const half = SAMPLE / 2;
  let both = 0;
  let left = 0;
  let right = 0;
  for (let y = 0; y < SAMPLE; y++) {
    // Relative to the rest of the row, because sky and ground alone make halves alike.
    const mean = [0, half].map((start) => {
      let sum = 0;
      for (let x = 0; x < half; x++) sum += light(start + x, y);
      return sum / half;
    });
    for (let x = 0; x < half; x++) {
      const a = light(x, y) - mean[0];
      const b = light(half + x, y) - mean[1];
      both += a * b;
      left += a * a;
      right += b * b;
    }
  }
  // Nearly even pictures, such as a black first frame, say nothing.
  const enough = SAMPLE * half * 30;
  return left < enough || right < enough ? undefined : both / Math.sqrt(left * right);
}
