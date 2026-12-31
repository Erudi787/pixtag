import { PlusIcon } from "@phosphor-icons/react";
import type { Filter, Tag } from "../api";

interface Props {
  tags: Tag[];
  filter: Filter;
  onChange: (filter: Filter) => void;
  /** Unticks every tag. */
  onClear: () => void;
  /** Opens what a right-click offers for a tag. */
  onMenu: (tag: Tag, x: number, y: number) => void;
  /** Whether the page with all tags is open. */
  managing: boolean;
  onManage: () => void;
  onNew: () => void;
}

/** Lists the tags in the open folder, to show only what has the chosen ones. */
export function TagFilter({
  tags,
  filter,
  onChange,
  onClear,
  onMenu,
  managing,
  onManage,
  onNew,
}: Props) {
  const active = new Set(filter.tagIds);
  const listed = tags.filter((tag) => tag.usesHere > 0 || active.has(tag.id));

  const toggle = (id: number) => {
    const next = new Set(active);
    if (!next.delete(id)) next.add(id);
    onChange({ ...filter, tagIds: [...next] });
  };

  return (
    <section className="tag-filter" aria-label="Filter by tag">
      <div className="tag-filter-head">
        <h2>Tags</h2>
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
        {active.size > 0 ? (
          <button title="Untick all tags" onClick={onClear}>
            Clear
          </button>
        ) : (
          <button className="new-tags" title="Make new tags" onClick={onNew}>
            <PlusIcon size={12} />
            New
          </button>
        )}
        <button aria-pressed={managing} title="Rename, merge and delete tags" onClick={onManage}>
          Manage
        </button>
      </div>
      <ul>
        {listed.map((tag) => (
          <li key={tag.id}>
            <label
              className="tag-row"
              title={tag.name}
              onContextMenu={(event) => {
                event.preventDefault();
                onMenu(tag, event.clientX, event.clientY);
              }}
            >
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
