"use client";

import { useState } from "react";

/** A place to drop files or choose them. */
export function FilePick({
  label,
  hint,
  accept,
  multiple = false,
  busy,
  onFiles,
}: {
  label: string;
  hint: string;
  accept?: string;
  multiple?: boolean;
  busy: boolean;
  onFiles: (files: File[]) => void;
}) {
  const [over, setOver] = useState(false);
  const take = (list: FileList | null) => {
    const all = [...(list ?? [])];
    if (all.length && !busy) onFiles(multiple ? all : all.slice(0, 1));
  };
  return (
    <div
      className="d-drop"
      data-over={over || undefined}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        take(e.dataTransfer.files);
      }}
    >
      <label className="pb-button pb-button--quiet">
        {busy ? "Uploading…" : label}
        <input
          type="file"
          accept={accept}
          multiple={multiple}
          disabled={busy}
          onChange={(e) => {
            take(e.target.files);
            e.target.value = "";
          }}
        />
      </label>
      <p>{hint}</p>
    </div>
  );
}
