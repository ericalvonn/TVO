"use client";

import Link from "next/link";
import { use } from "react";
import { WorkspacePage, useWs } from "@/components/Workspace";
import { Alert, EmptyState, Messages, useAction, useApi } from "@/components/ui";
import { api } from "@/lib/api";

interface Side {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  source: string;
  createdAt: string;
}
interface Pair {
  reason: string;
  a: Side;
  b: Side;
}

function Card({ s }: { s: Side }) {
  const ws = useWs();
  return (
    <div className="pb-card" style={{ flex: "1 1 220px" }}>
      <p style={{ margin: 0 }}>
        <Link href={`${ws.base}/contacts/${s.id}`}>
          <strong>{s.name}</strong>
        </Link>
      </p>
      <p className="pb-muted" style={{ margin: 0 }}>
        {s.email ?? "No email"} · {s.phone ?? "No phone"}
        <br />
        Added{" "}
        {s.source === "import" ? "by import" : s.source === "form" ? "from a form" : "by hand"}
      </p>
    </div>
  );
}

function Duplicates() {
  const ws = useWs();
  const { data, reload } = useApi<Pair[]>(ws.manage ? `/api/orgs/${ws.slug}/duplicates` : null);
  const act = useAction();
  if (!ws.manage) return <Alert kind="info">Your owner or manager reviews duplicates.</Alert>;
  const merge = (keep: Side, other: Side) =>
    void act.run(async () => {
      await api(`/api/orgs/${ws.slug}/contacts/${keep.id}/merge`, { body: { mergeId: other.id } });
      await reload();
    }, `Merged into ${keep.name}. Blank details were filled in from the other record; nothing was overwritten.`);
  return (
    <>
      <h1>Possible duplicates</h1>
      <p className="pb-muted">
        Merging moves every {ws.labels.item.toLowerCase()}, note, file and form answer onto the
        record you keep. It&apos;s logged.
      </p>
      <Messages error={act.error} done={act.done} />
      {data?.length === 0 && <EmptyState title="No duplicates found" />}
      <ul className="pb-list" style={{ marginTop: 16 }}>
        {data?.map((p) => (
          <li key={`${p.a.id}-${p.b.id}`} className="pb-stack">
            <p style={{ margin: 0 }}>
              <strong>Same {p.reason.replace(/^same /, "")}</strong>
            </p>
            <div className="pb-row" style={{ alignItems: "stretch" }}>
              <Card s={p.a} />
              <Card s={p.b} />
            </div>
            <div className="pb-row">
              <button
                type="button"
                className="pb-button pb-button--quiet"
                disabled={act.busy}
                onClick={() => merge(p.a, p.b)}
              >
                Keep the first, merge the second
              </button>
              <button
                type="button"
                className="pb-button pb-button--quiet"
                disabled={act.busy}
                onClick={() => merge(p.b, p.a)}
              >
                Keep the second, merge the first
              </button>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <Duplicates />
    </WorkspacePage>
  );
}
