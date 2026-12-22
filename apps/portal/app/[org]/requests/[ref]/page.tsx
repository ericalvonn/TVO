"use client";

import { use, useState } from "react";
import { NotConnected, PortalPage, call, usePortal, when } from "@/lib/portal";

interface Detail {
  request: {
    ref: string;
    title: string;
    status: string;
    open: boolean;
    for: string;
    submittedAt: string;
  };
  updates: { id: string; kind: "status" | "message" | string; body: string; at: string }[];
  files: { id: string; filename: string; at: string }[];
}

function Body({ slug, refId, orgName }: { slug: string; refId: string; orgName: string }) {
  const { data, error } = usePortal<Detail>(slug, `/api/portal/${slug}/requests/${refId}`);
  const [fileError, setFileError] = useState<string | null>(null);
  if (error)
    return error.status === 404 ? (
      <>
        <h1>We couldn&apos;t find that request</h1>
        <NotConnected name={orgName} />
      </>
    ) : (
      <div className="pb-alert pb-alert--error" role="alert">
        {error.message}
      </div>
    );
  if (!data) return <p role="status">Loading…</p>;
  const r = data.request;
  const download = async (id: string) => {
    setFileError(null);
    try {
      const { url } = await call<{ url: string }>(`/api/portal/${slug}/files/${id}/link`);
      window.location.assign(url);
    } catch {
      setFileError("We couldn't open that file. Please try again.");
    }
  };
  return (
    <>
      <p className="pb-muted" style={{ margin: 0 }}>
        Reference {r.ref}
      </p>
      <h1>{r.title}</h1>
      <div className="pb-card pb-card--cream">
        <p style={{ margin: 0, fontSize: "1.15rem" }}>
          Status: <strong>{r.status}</strong>
        </p>
        <p className="pb-muted" style={{ margin: "4px 0 0" }}>
          For {r.for} · sent {when(r.submittedAt)}
        </p>
      </div>
      <section aria-labelledby="h-updates" style={{ marginTop: 24 }}>
        <h2 id="h-updates">Updates</h2>
        {data.updates.length ? (
          <ol className="pb-timeline">
            {data.updates.map((u) => (
              <li key={u.id}>
                <p style={{ margin: 0, whiteSpace: "pre-wrap" }}>
                  {u.kind === "status" ? <strong>{u.body}</strong> : u.body}
                </p>
                <p className="pb-muted" style={{ margin: 0, fontSize: "0.875rem" }}>
                  <time dateTime={u.at}>{when(u.at)}</time>
                </p>
              </li>
            ))}
          </ol>
        ) : (
          <p>No updates yet. We&apos;ll post them here as things move.</p>
        )}
      </section>
      {data.files.length > 0 && (
        <section aria-labelledby="h-files" style={{ marginTop: 24 }}>
          <h2 id="h-files">Files for you</h2>
          {fileError && (
            <div className="pb-alert pb-alert--error" role="alert">
              {fileError}
            </div>
          )}
          <ul className="pb-list">
            {data.files.map((f) => (
              <li key={f.id}>
                <button
                  type="button"
                  className="pb-link-button"
                  onClick={() => void download(f.id)}
                >
                  Download {f.filename}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export default function Page({ params }: { params: Promise<{ org: string; ref: string }> }) {
  const { org: slug, ref } = use(params);
  return (
    <PortalPage slug={slug}>
      {(org) => <Body slug={slug} refId={ref} orgName={org.name} />}
    </PortalPage>
  );
}
