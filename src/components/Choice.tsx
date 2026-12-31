interface Props<T extends string> {
  label: string;
  value: T;
  /** What to show for each value. */
  options: Record<T, string> | [T, string][];
  onChange: (value: T) => void;
}

/** A list to choose one of a few options from. */
export function Choice<T extends string>({ label, value, options, onChange }: Props<T>) {
  const entries = Array.isArray(options) ? options : (Object.entries(options) as [T, string][]);
  return (
    <select
      className="choice"
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value as T)}
    >
      {entries.map(([value, text]) => (
        <option key={value} value={value}>
          {text}
        </option>
      ))}
    </select>
  );
}
