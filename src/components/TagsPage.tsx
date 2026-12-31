import type { ReactNode } from "react";
import { PencilSimpleIcon, TrashIcon } from "@phosphor-icons/react";
import type { Tag } from "../api";
import { plural } from "../folders";

interface Props {
  back: ReactNode;
  tags: Tag[];
  onRename: (tag: Tag) => void;
  onDelete: (tag: Tag) => void;
}

/** Lists every tag, to rename, merge and delete them. */
export function TagsPage({ back, tags, onRename, onDelete }: Props) {
  return (
    <div className="page">
      <header>
        {back}
        <h1>Tags</h1>
        <span className="summary">{plural(tags.length, "tag")}</span>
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
                {tag.uses > 0 ? plural(tag.uses, "item") : "Only on missing or removed files"}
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
          <p>No tags yet. Open a folder, select something and press T to add one.</p>
        </div>
      )}
    </div>
  );
}
