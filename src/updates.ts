import { getVersion } from "@tauri-apps/api/app";

const LATEST = "https://api.github.com/repos/Erudi787/pixtag/releases/latest";
const TOLD_KEY = "updateTold";

/**
 * Asks GitHub for the newest version. Returns it if it is newer than this one and
 * the user was not told about it before.
 */
export async function findUpdate(): Promise<string | null> {
  const [current, response] = await Promise.all([getVersion(), fetch(LATEST)]);
  if (!response.ok) return null;
  const { tag_name } = (await response.json()) as { tag_name: string };
  const latest = /^v(\d+\.\d+\.\d+)$/.exec(tag_name)?.[1];
  if (!latest || !isNewer(latest, current)) return null;
  return localStorage.getItem(TOLD_KEY) === latest ? null : latest;
}

/** Keeps the user from being told about this version again. */
export function rememberUpdate(version: string) {
  localStorage.setItem(TOLD_KEY, version);
}

export function isNewer(version: string, than: string): boolean {
  const [a, b] = [version, than].map((text) => text.split(".").map(Number));
  const i = a.findIndex((part, i) => part !== b[i]);
  return i >= 0 && a[i] > b[i];
}
