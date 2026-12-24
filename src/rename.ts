/** How to make new file names. */
export interface Rule {
  mode: "replace" | "prefix" | "suffix" | "insert";
  /** Fixed text, placed before the counter. */
  text: string;
  counter: "number" | "lower" | "upper" | "none";
  /** Where to start counting: a number, or letters such as "a". */
  start: string;
  /** Fewest digits, adding leading zeros. Zero means enough for the last number. */
  digits: number;
  separator: string;
  /** How many characters of the old name go before inserted text. */
  position: number;
}

export const DEFAULT_RULE: Rule = {
  mode: "replace",
  text: "",
  counter: "number",
  start: "1",
  digits: 0,
  separator: "_",
  position: 0,
};

/** 1 is a, 26 is z, 27 is aa, as in spreadsheet columns. */
export function toLetters(value: number): string {
  let letters = "";
  for (let n = value; n > 0; n = Math.floor((n - 1) / 26)) {
    letters = String.fromCharCode(97 + ((n - 1) % 26)) + letters;
  }
  return letters;
}

/** Reads where to start counting, or returns null if it makes no sense. */
export function parseStart({ counter, start }: Rule): number | null {
  const text = start.trim().toLowerCase();
  if (counter === "none") return 0;
  if (counter === "number") return /^\d{1,9}$/.test(text) ? Number(text) : null;
  if (!/^[a-z]{1,4}$/.test(text)) return null;
  return [...text].reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 96, 0);
}

/** Makes a new name for each file in turn, keeping its extension. */
export function newNames(names: string[], rule: Rule): string[] {
  const start = parseStart(rule) ?? 1;
  const digits = rule.digits || String(start + names.length - 1).length;
  const count = (index: number) => {
    if (rule.counter === "none") return "";
    if (rule.counter === "number") return String(start + index).padStart(digits, "0");
    const letters = toLetters(start + index);
    return rule.counter === "upper" ? letters.toUpperCase() : letters;
  };
  const join = (...parts: string[]) => parts.filter(Boolean).join(rule.separator);

  return names.map((name, index) => {
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot) : "";
    const added = join(rule.text, count(index));
    if (rule.mode === "replace") return added + extension;
    if (rule.mode === "prefix") return join(added, stem) + extension;
    if (rule.mode === "suffix") return join(stem, added) + extension;
    const letters = [...stem];
    const before = letters.slice(0, rule.position).join("");
    return before + added + letters.slice(rule.position).join("") + extension;
  });
}
