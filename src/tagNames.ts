/** Between several tags. Not a comma, which can be part of one, such as "Paris, France". */
export const SEPARATOR = ";";

/** The tags in what was typed. Spaces around them do not matter. */
export function splitNames(text: string): string[] {
  return text
    .split(SEPARATOR)
    .map((name) => name.trim())
    .filter(Boolean);
}
