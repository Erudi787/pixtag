import type { Filter, Tag } from "../api";

interface Props {
  tags: Tag[];
  filter: Filter;
  onChange: (filter: Filter) => void;
}

/** Lists the tags in the open folder, to show only what has the chosen ones. */
export function TagFilter({ tags, filter, onChange }: Props) {
  const active = new Set(filter.tagIds);
  const listed = tags.filter((tag) => tag.usesHere > 0 || active.has(tag.id));
  if (listed.length === 0) return null;

  const toggle = (id: number) => {
    const next = new Set(active);
    if (!next.delete(id)) next.add(id);
    onChange({ ...filter, tagIds: [...next] });
  };

  return (
    <section className="tag-filter" aria-label="Filter by tag">
      <div className="tag-filter-head">
        <h2>Filter by tag</h2>
        {active.size > 1 && (
          <span role="group" aria-label="Which tags to match">
            {[true, false].map((matchAll) => (
              <button
                key={String(matchAll)}
                aria-pressed={filter.matchAll === matchAll}
                title={matchAll ? "Show what has every chosen tag" : "Show what has any chosen tag"}
                onClick={() => onChange({ ...filter, matchAll })}
              >
                {matchAll ? "All" : "Any"}
              </button>
            ))}
          </span>
        )}
      </div>
      <ul>
        {listed.map((tag) => (
          <li key={tag.id}>
            <label className="tag-row" title={tag.name}>
              <input type="checkbox" checked={active.has(tag.id)} onChange={() => toggle(tag.id)} />
              <span>{tag.name}</span>
              <span className="count">{tag.usesHere.toLocaleString()}</span>
            </label>
          </li>
        ))}
      </ul>
    </section>
  );
}
