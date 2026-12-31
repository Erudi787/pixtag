import type { ComponentProps } from "react";
import { FileDetails } from "./FileDetails";

export function InfoPanel(props: ComponentProps<typeof FileDetails>) {
  return (
    <aside className="info" aria-label="Info">
      <FileDetails {...props} />
    </aside>
  );
}
