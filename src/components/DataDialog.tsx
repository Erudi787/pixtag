import { useEffect, useId, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, type DataLocation, type Destination, type ScanProgress } from "../api";

interface Props {
  progress: ScanProgress | null;
  onClose: () => void;
}

/** Shows where pixtag keeps its own data, and moves it elsewhere. */
export function DataDialog({ progress, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [location, setLocation] = useState<DataLocation | null>(null);
  const [chosen, setChosen] = useState<Destination | null>(null);
  const [step, setStep] = useState<"choose" | "working" | "done">("choose");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  useEffect(() => {
    api
      .dataLocation()
      .then(setLocation)
      .catch((e) => setError(String(e)));
  }, []);

  const choose = async () => {
    setError(null);
    try {
      const path = await open({ directory: true, title: "Choose where pixtag keeps its data" });
      if (path) setChosen(await api.checkDataLocation(path));
    } catch (e) {
      setChosen(null);
      setError(String(e));
    }
  };

  const apply = async (destination: Destination) => {
    setError(null);
    setStep("working");
    try {
      await api.setDataLocation(destination, { ...localStorage });
      setStep("done");
    } catch (e) {
      setStep("choose");
      setError(String(e));
    }
  };

  /** What using the chosen folder does, and what the button for it says. */
  const plan = !chosen
    ? null
    : chosen.existing
      ? {
          text: "This folder already has a pixtag library, which will be opened. The current one is left as it is, and the two are not combined.",
          action: "Open this library",
        }
      : location?.isOpen
        ? {
            text: "Your library is copied there. The old copy stays until you delete it.",
            action: "Copy and switch",
          }
        : {
            text: "Starts an empty library there, without your tags and playlists. If you have a library already, choose its folder instead.",
            action: "Start an empty library",
          };
  const percent =
    progress?.stage === "copying" && Math.round((progress.done / progress.total) * 100);

  return (
    <dialog
      ref={dialog}
      className="dialog data-dialog"
      aria-labelledby={`${id}-title`}
      onCancel={(event) => {
        // Escape would leave the old library on screen while the new one is open.
        event.preventDefault();
        if (step === "choose") onClose();
      }}
    >
      <div className="tag-editor-body">
        <h2 id={`${id}-title`}>Data location</h2>
        {step === "done" ? (
          <>
            <p>
              pixtag now keeps its data in <b>{chosen?.path}</b>.
            </p>
            {location?.isOpen && (
              <p>
                {chosen?.existing ? "The other library is" : "The old copy is"} still in{" "}
                <b>{location.path}</b>.
                {!chosen?.existing &&
                  " To free that space, close pixtag, check that all is well when you open it again, and then delete that folder."}
              </p>
            )}
            <div className="dialog-end">
              <span />
              <button className="primary" autoFocus onClick={() => window.location.reload()}>
                Continue
              </button>
            </div>
          </>
        ) : (
          <>
            <p>
              Your tags, playlists and thumbnails are kept here. Your photos and videos are not
              affected by this.
            </p>
            <p className="data-path">
              <b>{location?.path ?? "…"}</b>
              {location?.isOpen && <span>{formatSize(location.bytes)}</span>}
              {location && !location.isOpen && <span>Could not be opened</span>}
            </p>
            {location?.isFixed && (
              <p>This is set by PIXTAG_DATA_DIR, so it can&apos;t be changed here.</p>
            )}
            {chosen && plan && (
              <>
                <p className="data-path">
                  <b>{chosen.path}</b>
                  <span>New location</span>
                </p>
                <p>{plan.text}</p>
              </>
            )}
            {error && (
              <p className="tag-error" role="alert">
                {error}
              </p>
            )}
            {step === "working" ? (
              <p role="status">
                {chosen?.existing ? "Opening…" : `Copying… ${percent ? `${percent}%` : ""}`}
              </p>
            ) : (
              <div className="dialog-end">
                <button disabled={!location || location.isFixed} onClick={choose}>
                  {chosen ? "Choose another" : "Choose a folder"}
                </button>
                <span />
                <button onClick={onClose}>{chosen ? "Cancel" : "Close"}</button>
                {chosen && plan && (
                  <button className="primary" onClick={() => apply(chosen)}>
                    {plan.action}
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </dialog>
  );
}

function formatSize(bytes: number): string {
  const megabytes = bytes / 1024 ** 2;
  if (megabytes >= 1024) return `${(megabytes / 1024).toFixed(1)} GB`;
  return `${megabytes < 10 ? megabytes.toFixed(1) : Math.round(megabytes)} MB`;
}
