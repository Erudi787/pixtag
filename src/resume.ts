import { api, type Photo } from "./api";

// In seconds.
/** Shorter videos always start at the beginning. */
const MIN_LENGTH = 60;
/** Leaving a video this early does not change where it continues. */
const MIN_WATCHED = 10;
/** Leaving it this close to the end counts as finished. */
const END = 15;

/** What changed since the videos were listed, by id. */
const changed = new Map<number, number | null>();

/** Where to continue a video, in seconds, or null to start at the beginning. */
export function resumeTime(photo: Photo): number | null {
  const ms = changed.has(photo.id) ? changed.get(photo.id)! : photo.resumeMs;
  return ms === null ? null : ms / 1000;
}

/** Whether a video can still continue there, as the file may have changed. */
export function canResume(video: HTMLVideoElement, seconds: number): boolean {
  return video.duration >= MIN_LENGTH && seconds <= video.duration - END;
}

/** Remembers where a video is now, or forgets it once it was watched to the end. */
export function remember(photo: Photo, video: HTMLVideoElement): Promise<void> {
  const { currentTime, duration } = video;
  if (!Number.isFinite(duration) || currentTime < MIN_WATCHED) return Promise.resolve();
  return save(photo, canResume(video, currentTime) ? Math.round(currentTime * 1000) : null);
}

export function forget(photo: Photo): Promise<void> {
  return save(photo, null);
}

function save(photo: Photo, ms: number | null): Promise<void> {
  const before = resumeTime(photo);
  if (ms === (before === null ? null : before * 1000)) return Promise.resolve();
  changed.set(photo.id, ms);
  // Failing to save this is not worth interrupting anyone.
  return api.setResume(photo.id, ms).catch(() => {});
}
