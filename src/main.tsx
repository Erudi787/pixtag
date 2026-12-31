import React from "react";
import ReactDOM from "react-dom/client";
import { IconContext } from "@phosphor-icons/react";
import App from "./App";
import "./styles.css";

/** Every icon has text or a label next to it, so screen readers can skip them. */
const ICONS = { size: 16, "aria-hidden": true };

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <IconContext value={ICONS}>
      <App />
    </IconContext>
  </React.StrictMode>,
);
