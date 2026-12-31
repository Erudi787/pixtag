import { useEffect, useState } from "react";
import { api, type Photo, type PhotoDetails } from "../api";
import { formatDuration } from "../folders";

interface Props {
  photo: Photo;
  size: { width: number; height: number } | null;
  tags: string[];
}

/** What is known about a photo or video, and its file. */
export function FileDetails({ photo, size, tags }: Props) {
  const [result, setResult] = useState<{ id: number; details?: PhotoDetails; error?: string }>();

  useEffect(() => {
    let stale = false;
    api
      .photoDetails(photo.id)
      .then((details) => !stale && setResult({ id: photo.id, details }))
      .catch((e) => !stale && setResult({ id: photo.id, error: String(e) }));
    return () => {
      stale = true;
    };
  }, [photo.id, photo.hash]);

  const current = result?.id === photo.id ? result : undefined;
  const d = current?.details;
  const megapixels = size && (size.width * size.height) / 1e6;
  const rows: [string, string | null | undefined][] = [
    ["Tags", tags.join(", ")],
    ["Taken", d?.takenAt && formatDate(d.takenAt)],
    [
      "Dimensions",
      size &&
        `${size.width} × ${size.height}${!photo.video && megapixels! >= 1 ? ` (${megapixels!.toFixed(1)} MP)` : ""}`,
    ],
    ["Length", photo.durationMs === null ? null : formatDuration(photo.durationMs)],
    ["File size", d && formatBytes(d.size)],
    ["Camera", d?.camera],
    ["Lens", d?.lens],
    ["Exposure", d && [d.shutter, d.aperture, d.iso].filter(Boolean).join(", ")],
    ["Focal length", d?.focalLength],
    ["Modified", d && formatDate(d.modifiedMs)],
    ["Location on disk", photo.path],
  ];

  return (
    <>
      {current?.error && <p className="details-error">{current.error}</p>}
      <dl className="details">
        {rows.map(
          ([label, value]) =>
            value && (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ),
        )}
      </dl>
    </>
  );
}

function formatDate(value: string | number): string {
  return new Date(value).toLocaleString(undefined, { dateStyle: "long", timeStyle: "short" });
}

function formatBytes(bytes: number): string {
  return bytes < 1e6 ? `${Math.ceil(bytes / 1e3)} KB` : `${(bytes / 1e6).toFixed(1)} MB`;
}
