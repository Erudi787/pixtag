import type { ReactNode } from "react";
import { PencilSimpleIcon, PlusIcon, TrashIcon } from "@phosphor-icons/react";
import type { Tag } from "../api";
import { plural } from "../folders";

interface Props {
  back: ReactNode;
  tags: Tag[];
  onNew: () => void;
  onRename: (tag: Tag) => void;
  onDelete: (tag: Tag) => void;
}

/** Lists every tag, to rename, merge and delete them, and to make new ones. */
export function TagsPage({ back, tags, onNew, onRename, onDelete }: Props) {
  return (
    <div className="page">
      <header>
        {back}
        <h1>Tags</h1>
        <span className="summary">{plural(tags.length, "tag")}</span>
        <span className="header-actions">
          <button onClick={onNew}>
            <PlusIcon />
            New tags
          </button>
        </span>
      </header>
      <p className="page-note">
        To merge two tags, rename one to the name of the other. Changes here reach everything that
        has the tag, but never the files themselves.
      </p>
      {tags.length > 0 ? (
        <ul className="tag-list">
          {tags.map((tag) => (
            <li key={tag.id}>
              <span className="tag-list-name" title={tag.name}>
                {tag.name}
              </span>
              <span className="uses">
                {tag.uses > 0
                  ? plural(tag.uses, "item")
                  : tag.unused
                    ? "Not used yet"
                    : "Only on missing or removed files"}
              </span>
              <button aria-label={`Rename ${tag.name}`} onClick={() => onRename(tag)}>
                <PencilSimpleIcon />
                Rename
              </button>
              <button aria-label={`Delete ${tag.name}`} onClick={() => onDelete(tag)}>
                <TrashIcon />
                Delete
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="empty">
          <p>
            No tags yet. Click <b>New tags</b>, or open a folder, select something and press T.
          </p>
        </div>
      )}
    </div>
  );
}
