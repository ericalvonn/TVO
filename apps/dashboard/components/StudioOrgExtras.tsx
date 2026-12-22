"use client";

import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api";
import { Field, Messages, TextArea, formatDay, useAction, useApi } from "./ui";

interface Forms {
  slug: string;
  title: string;
  status: string;
  submissions: number;
}

/** Studio-only settings added in Phase 1: launch date, widget origins, forms, studio work. */
export function StudioOrgExtras({
  slug,
  launchedAt,
  widgetOrigins,
  hasSupport,
  onSaved,
}: {
  slug: string;
  launchedAt: string | null;
  widgetOrigins: string[];
  hasSupport: boolean;
  onSaved: () => void;
}) {
  const [launch, setLaunch] = useState(launchedAt ? launchedAt.slice(0, 10) : "");
  const [origins, setOrigins] = useState(widgetOrigins.join("\n"));
  const forms = useApi<Forms[]>(hasSupport ? `/api/orgs/${slug}/forms` : null);
  const act = useAction();
  const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "https://API_HOST";
  const firstForm = forms.data?.find((f) => f.status === "published")?.slug ?? "FORM_SLUG";

  return (
    <div className="pb-grid" style={{ marginTop: 32 }}>
      <section className="pb-card pb-stack" aria-labelledby="launch-h">
        <h2 id="launch-h">Launch and website widgets</h2>
        <form
          className="pb-stack"
          onSubmit={(e) => {
            e.preventDefault();
            void act.run(async () => {
              await api(`/api/studio/orgs/${slug}`, {
                method: "PATCH",
                body: {
                  launchedAt: launch ? `${launch}T12:00:00Z` : null,
                  widgetOrigins: origins
                    .split(/[\s,]+/)
                    .map((o) => o.trim())
                    .filter(Boolean),
                },
              });
              onSaved();
            }, "Saved.");
          }}
        >
          <Field
            label="Launch date"
            hint="Monthly studio time starts here. Work before it counts as onboarding."
            type="date"
            value={launch}
            onChange={(e) => setLaunch(e.target.value)}
          />
          {launchedAt && (
            <p className="pb-muted" style={{ margin: 0 }}>
              Launched {formatDay(launchedAt)}.
            </p>
          )}
          <TextArea
            label="Websites allowed to embed forms"
            hint="One address per line, like https://example.org"
            value={origins}
            onChange={(e) => setOrigins(e.target.value)}
            rows={3}
          />
          <Messages error={act.error} done={act.done} />
          <div>
            <button type="submit" className="pb-button" disabled={act.busy}>
              Save launch and widgets
            </button>
          </div>
        </form>
        <div className="pb-field">
          <label htmlFor="embed">Embed code for their site</label>
          <textarea
            id="embed"
            className="pb-textarea"
            readOnly
            rows={3}
            value={`<div data-pb-request data-org="${slug}" data-form="${firstForm}"></div>\n<script src="${apiUrl}/widgets/request.js" async></script>`}
          />
        </div>
      </section>
      <section className="pb-card pb-stack" aria-labelledby="work-h">
        <h2 id="work-h">Studio work and forms</h2>
        <p style={{ margin: 0 }}>
          <Link href={`/studio/orgs/${slug}/work`}>Requests and time log</Link>
        </p>
        {hasSupport ? (
          <>
            <ul className="pb-list">
              {forms.data?.map((f) => (
                <li key={f.slug}>
                  <Link href={`/studio/orgs/${slug}/forms/${f.slug}`}>{f.title}</Link>{" "}
                  <span className="pb-muted">
                    ({f.status}, {f.submissions} {f.submissions === 1 ? "response" : "responses"})
                  </span>
                </li>
              ))}
            </ul>
            <Link className="pb-button pb-button--quiet" href={`/studio/orgs/${slug}/forms/new`}>
              Build a new form
            </Link>
          </>
        ) : (
          <p className="pb-muted" style={{ margin: 0 }}>
            Open support access to build or change their forms.
          </p>
        )}
      </section>
    </div>
  );
}
