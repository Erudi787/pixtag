import { api } from "./api";

const TOLD_KEY = "updateTold";

/** Returns the newest version if it is newer than this one, and the user was not told before. */
export async function findUpdate(): Promise<string | null> {
  const latest = await api.checkUpdate();
  return localStorage.getItem(TOLD_KEY) === latest ? null : latest;
}

/** Keeps the user from being told about this version again. */
export function rememberUpdate(version: string) {
  localStorage.setItem(TOLD_KEY, version);
}
