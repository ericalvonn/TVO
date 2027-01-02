"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { shrinkPhoto, upload } from "@/lib/upload";
import { photoAddress, type Photo, type SitePage, type Value } from "@/lib/website";
import { FilePick } from "./FilePick";
import { Alert, Checkbox, Field, Messages, TextArea, useAction, useApi } from "./ui";
import { useWs } from "./Workspace";

function Thumb({ src, alt }: { src: string | null; alt: string }) {
  const [broken, setBroken] = useState(false);
  return src && !broken ? (
    <img className="d-thumb" src={src} alt={alt} onError={() => setBroken(true)} />
  ) : (
    <span className="d-thumb d-thumb--none">{src ? "On your website" : "No photo"}</span>
  );
}

/** One photo: replace it, describe it, or take it off. */
function PhotoBox({
  label,
  value,
  address,
  busy,
  onFile,
  onChange,
  onRemove,
  canHide = false,
}: {
  label: string;
  value: Photo;
  address: string | null;
  busy: boolean;
  onFile: (f: File) => void;
  onChange: (v: Photo) => void;
  onRemove?: () => void;
  canHide?: boolean;
}) {
  return (
    <div className="d-photo">
      <Thumb key={address} src={value.hide ? null : address} alt={value.alt} />
      <div className="pb-stack" style={{ flex: "1 1 240px", minWidth: 0 }}>
        {!value.hide && (
          <Field
            label={`What ${label} shows`}
            hint="A few words for people who can't see it."
            maxLength={300}
            value={value.alt}
            onChange={(e) => onChange({ ...value, alt: e.target.value })}
          />
        )}
        <div className="pb-row">
          {!value.hide && (
            <span className="d-drop" style={{ padding: 0, border: 0 }}>
              <label className="pb-button pb-button--quiet">
                {busy ? "Uploading…" : "Replace"}
                <span className="pb-sr"> {label}</span>
                <input
                  type="file"
                  accept="image/*,.heic"
                  disabled={busy}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) onFile(f);
                  }}
                />
              </label>
            </span>
          )}
          {onRemove && (
            <button type="button" className="pb-button pb-button--quiet" onClick={onRemove}>
              Remove<span className="pb-sr"> {label}</span>
            </button>
          )}
          {canHide && (
            <Checkbox
              label="Take this photo off the page"
              checked={Boolean(value.hide)}
              onChange={(e) => {
                const next = { ...value };
                if (e.target.checked) next.hide = true;
                else delete next.hide;
                onChange(next);
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/** Every spot on one page, in a plain form. */
export function PageEditor({
  id,
  canPublish,
  onDone,
  onClose,
}: {
  id: string;
  canPublish: boolean;
  onDone: (published: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const ws = useWs();
  const { data: p, error } = useApi<SitePage>(`/api/ws/${ws.slug}/website/pages/${id}`);
  const [now, setNow] = useState<Record<string, Value>>({});
  const [ours, setOurs] = useState<Record<string, string>>({});
  const act = useAction();
  if (error) return <Alert kind="error">{error.message}</Alert>;
  if (!p) return <p role="status">Loading…</p>;
  const page = new URL(p.path, p.url).toString();
  const photos = { ...p.photos, ...ours };
  const set = (f: string, v: Value) => setNow((was) => ({ ...was, [f]: v }));
  const put = (files: File[], then: (ids: string[]) => void) =>
    void act.run(async () => {
      const ids: string[] = [];
      for (const f of files) {
        const r = await upload<{ id: string; url: string }>(
          `/api/ws/${ws.slug}/website/photos?${new URLSearchParams({ name: f.name })}`,
          await shrinkPhoto(f),
        );
        setOurs((was) => ({ ...was, [r.id]: r.url }));
        ids.push(r.id);
      }
      then(ids);
    });
  const edits = Object.entries(now).map(([field, value]) => ({ field, value }));
  return (
    <form
      className="pb-card pb-stack"
      aria-labelledby="edit-h"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!edits.length) return act.setError("Nothing is different yet.");
        void act.run(async () => {
          const r = await api<{ published: boolean }>(`/api/ws/${ws.slug}/website/changes`, {
            body: { page: p.id, edits },
          });
          await onDone(r.published);
        });
      }}
    >
      <div className="pb-row" style={{ justifyContent: "space-between" }}>
        <h2 id="edit-h" style={{ margin: 0 }}>
          Change the {p.title} page
        </h2>
        <button type="button" className="pb-button pb-button--quiet" onClick={onClose}>
          Close
        </button>
      </div>
      {p.fields.map((f) => {
        const v = now[f.id] ?? f.value;
        const back = f.changed && JSON.stringify(v) !== JSON.stringify(f.original) && (
          <div>
            <button type="button" className="pb-textbutton" onClick={() => set(f.id, f.original)}>
              Use what the website first said<span className="pb-sr"> for {f.label}</span>
            </button>
          </div>
        );
        return (
          <div key={f.id} className="d-spot pb-stack">
            {f.kind === "words" &&
              ((f.original.text ?? v.text ?? "").length > 80 || v.text?.includes("\n") ? (
                <TextArea
                  label={f.label}
                  rows={Math.min(10, Math.max(3, Math.ceil((v.text ?? "").length / 70)))}
                  maxLength={5000}
                  value={v.text ?? ""}
                  onChange={(e) => set(f.id, { text: e.target.value })}
                />
              ) : (
                <Field
                  label={f.label}
                  maxLength={5000}
                  value={v.text ?? ""}
                  onChange={(e) => set(f.id, { text: e.target.value })}
                />
              ))}
            {f.kind === "button" && (
              <fieldset className="d-group">
                <legend>{f.label}</legend>
                <div className="pb-grid">
                  <Field
                    label="Button words"
                    maxLength={120}
                    value={v.text ?? ""}
                    onChange={(e) => set(f.id, { text: e.target.value, href: v.href ?? "" })}
                  />
                  <Field
                    label="Where it goes"
                    hint="A full link, or a page like /contact"
                    maxLength={500}
                    value={v.href ?? ""}
                    onChange={(e) => set(f.id, { text: v.text ?? "", href: e.target.value })}
                  />
                </div>
              </fieldset>
            )}
            {f.kind === "photo" && (
              <fieldset className="d-group">
                <legend>{f.label}</legend>
                <PhotoBox
                  label={f.label.toLowerCase()}
                  value={{ alt: "", ...v }}
                  address={photoAddress({ alt: "", ...v }, photos, page)}
                  busy={act.busy}
                  canHide={Boolean(v.photo || v.src)}
                  onChange={(x) => set(f.id, x)}
                  onFile={(file) => put([file], ([photo]) => set(f.id, { photo, alt: "" }))}
                />
              </fieldset>
            )}
            {f.kind === "gallery" && (
              <fieldset className="d-group pb-stack">
                <legend>{f.label}</legend>
                {(v.photos ?? []).map((x, i, all) => (
                  <PhotoBox
                    key={`${x.photo ?? x.src}-${i}`}
                    label={`photo ${i + 1}`}
                    value={x}
                    address={photoAddress(x, photos, page)}
                    busy={act.busy}
                    onChange={(y) => set(f.id, { photos: all.map((z, j) => (i === j ? y : z)) })}
                    onFile={(file) =>
                      put([file], ([photo]) =>
                        set(f.id, {
                          photos: all.map((z, j) => (i === j ? { photo, alt: "" } : z)),
                        }),
                      )
                    }
                    onRemove={
                      all.length > 1
                        ? () => set(f.id, { photos: all.filter((_, j) => j !== i) })
                        : undefined
                    }
                  />
                ))}
                <FilePick
                  label="Add photos"
                  hint="Or drop them here."
                  accept="image/*,.heic"
                  multiple
                  busy={act.busy}
                  onFiles={(files) =>
                    put(files, (ids) =>
                      set(f.id, {
                        photos: [...(v.photos ?? []), ...ids.map((photo) => ({ photo, alt: "" }))],
                      }),
                    )
                  }
                />
              </fieldset>
            )}
            {back}
          </div>
        );
      })}
      <Messages error={act.error} done={act.done} />
      <div className="pb-row">
        <button type="submit" className="pb-button pb-button--accent" disabled={act.busy}>
          {canPublish ? "Publish to your website" : "Send for an OK"}
        </button>
        <p className="pb-muted" style={{ margin: 0, flex: "1 1 200px" }}>
          {canPublish
            ? "It shows on your website within a minute. You can undo it."
            : "An owner or manager looks at it before it shows on the website."}
        </p>
      </div>
    </form>
  );
}
