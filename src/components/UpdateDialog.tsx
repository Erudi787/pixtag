import { useEffect, useId, useRef, useState } from "react";
import { api } from "../api";

interface Props {
  /** The version that is running. */
  current: string;
  onClose: () => void;
}

type Step = "checking" | "newest" | "found" | "downloading" | "installing" | "failed";

/** Looks for a newer version of pixtag, and installs it. */
export function UpdateDialog({ current, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closed = useRef(false);
  const id = useId();
  const [step, setStep] = useState<Step>("checking");
  const [version, setVersion] = useState<string | null>(null);
  const [percent, setPercent] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    const element = dialog.current!;
    closed.current = false;
    element.showModal();
    return () => {
      closed.current = true;
      element.close();
    };
  }, []);

  const fail = (e: unknown) => {
    setError(String(e));
    setStep("failed");
  };

  useEffect(() => {
    let stale = false;
    api
      .checkUpdate()
      .then((version) => {
        if (stale) return;
        setVersion(version);
        setStep(version ? "found" : "newest");
      })
      .catch((e) => !stale && fail(e));
    return () => {
      stale = true;
    };
  }, []);

  const update = async () => {
    setPercent(0);
    setStep("downloading");
    try {
      await api.downloadUpdate(setPercent);
      // Closing the window calls it off.
      if (closed.current) return;
      setStep("installing");
      await api.installUpdate();
    } catch (e) {
      fail(e);
    }
  };

  return (
    <dialog
      ref={dialog}
      className="dialog data-dialog"
      aria-labelledby={`${id}-title`}
      onCancel={(event) => {
        event.preventDefault();
        if (step !== "installing") onClose();
      }}
    >
      <div className="tag-editor-body">
        <h2 id={`${id}-title`}>
          {version ? `Update to pixtag ${version}` : `You have pixtag ${current}`}
        </h2>
        <div role="status">
          {step === "checking" && <p>Looking for a newer version…</p>}
          {step === "newest" && <p>This is the newest version.</p>}
          {step === "found" && (
            <p>
              You have {current}. pixtag downloads the new version, closes, and opens again once it
              is installed. Your photos, tags and playlists stay as they are.
            </p>
          )}
          {step === "downloading" && <p>Downloading… {percent}%</p>}
          {step === "installing" && <p>Installing… pixtag closes and opens again by itself.</p>}
        </div>
        {step === "downloading" && <progress max={100} value={percent} />}
        {step === "failed" && (
          <p className="tag-error" role="alert">
            {version ? "The update did not work" : "Could not look for a newer version"}: {error}
          </p>
        )}
        {step !== "installing" && (
          <div className="dialog-end">
            {(step === "found" || step === "failed") && (
              <button onClick={() => void api.openDownloads().catch(fail)}>
                {step === "found" ? "What's new" : "Open the download page"}
              </button>
            )}
            <span />
            <button onClick={onClose}>
              {step === "found" ? "Not now" : step === "downloading" ? "Cancel" : "Close"}
            </button>
            {step === "found" && (
              <button className="primary" autoFocus onClick={update}>
                Update
              </button>
            )}
          </div>
        )}
      </div>
    </dialog>
  );
}
