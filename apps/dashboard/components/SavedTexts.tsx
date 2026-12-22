"use client";

import { useState, type FormEvent } from "react";
import { api } from "@/lib/api";
import { Field, Messages, TextArea, useAction, useApi } from "./ui";

interface SavedText {
  id: string;
  name: string;
  body: string;
}

/** Short texts owners and managers reuse from the inbox. */
export function SavedTexts({ slug }: { slug: string }) {
  const r = useApi<{ texts: SavedText[] }>(`/api/ws/${slug}/saved-texts`);
  const act = useAction();
  const [name, setName] = useState("");
  const [body, setBody] = useState("");
  async function add(e: FormEvent) {
    e.preventDefault();
    const ok = await act.run(
      () => api(`/api/ws/${slug}/saved-texts`, { body: { name, body } }),
      "Saved. It's ready to use in the inbox.",
    );
    if (ok) {
      setName("");
      setBody("");
      await r.reload();
    }
  }
  return (
    <section className="pb-stack" aria-labelledby="saved-h">
      <h2 id="saved-h" style={{ margin: 0 }}>
        Saved texts
      </h2>
      <p className="pb-muted" style={{ margin: 0 }}>
        Write it once, use it from the inbox. Texts start with your organization&apos;s name.
      </p>
      {r.data && r.data.texts.length > 0 && (
        <ul className="pb-list pb-stack" style={{ padding: 0 }}>
          {r.data.texts.map((t) => (
            <li key={t.id} className="pb-card pb-row" style={{ justifyContent: "space-between" }}>
              <div>
                <strong>{t.name}</strong>
                <p style={{ margin: "4px 0 0" }}>{t.body}</p>
              </div>
              <button
                type="button"
                className="pb-button pb-button--quiet"
                disabled={act.busy}
                onClick={() =>
                  void act
                    .run(
                      () => api(`/api/ws/${slug}/saved-texts/${t.id}`, { method: "DELETE" }),
                      `Removed "${t.name}".`,
                    )
                    .then(() => r.reload())
                }
              >
                Remove <span className="pb-sr">{t.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="pb-card pb-stack" onSubmit={add} aria-label="Add a saved text">
        <Field
          label="Name"
          hint="Only your team sees this."
          value={name}
          maxLength={100}
          required
          onChange={(e) => setName(e.target.value)}
        />
        <TextArea
          label="Text"
          hint={`${body.length} of 640 characters`}
          value={body}
          maxLength={640}
          required
          rows={3}
          onChange={(e) => setBody(e.target.value)}
        />
        <Messages error={act.error} done={act.done} />
        <div>
          <button
            className="pb-button"
            type="submit"
            disabled={act.busy || !name.trim() || !body.trim()}
          >
            Save this text
          </button>
        </div>
      </form>
    </section>
  );
}
