"use client";

import Link from "next/link";
import { useState } from "react";
import { Shell } from "@/components/Shell";
import {
  Alert,
  EmptyState,
  Field,
  Messages,
  PageHead,
  Stat,
  TextArea,
  formatDay,
  formatMoney,
  useAction,
  useApi,
} from "@/components/ui";
import { api } from "@/lib/api";
import { toCents } from "@/lib/money";
import { orderStatus, type Order } from "@/lib/orders";
import { SessionGate } from "@/lib/session";

function OrderCard({ o, reload }: { o: Order; reload: () => Promise<void> }) {
  const act = useAction();
  const [price, setPrice] = useState(o.priceCents ? (o.priceCents / 100).toFixed(2) : "");
  const [note, setNote] = useState(o.priceNote);
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const st = orderStatus(o, true);
  const path = `/api/studio/orders/${o.id}`;
  const status = (next: string, said: string, why = "") =>
    void act.run(async () => {
      await api(`${path}/status`, { body: { status: next, reason: why } });
      await reload();
    }, said);
  const open = o.status === "requested" || o.status === "priced";
  return (
    <li className="pb-stack">
      <div className="pb-row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
        <div style={{ minWidth: 0, flex: "1 1 260px" }}>
          <strong>{o.title}</strong>
          <p className="pb-muted" style={{ margin: 0 }}>
            <Link href={`/studio/orgs/${o.org.slug}`}>{o.org.name}</Link>
            {o.requestedBy && `, ${o.requestedBy}`}, asked {formatDay(o.createdAt)}
            {o.neededOn && `, needed by ${formatDay(o.neededOn)}`}
          </p>
        </div>
        <span
          className={`pb-badge${st.tone === "warn" ? " pb-badge--warn" : st.tone === "good" ? " pb-badge--shared" : ""}`}
        >
          {st.text}
        </span>
      </div>
      {o.details && <p style={{ margin: 0, whiteSpace: "pre-wrap" }}>{o.details}</p>}
      {o.artworkName && (
        <p style={{ margin: 0 }}>
          <button
            type="button"
            className="pb-link-button"
            onClick={() =>
              void act.run(async () => {
                const { url } = await api<{ url: string }>(`${path}/artwork`);
                window.location.assign(url);
              })
            }
          >
            Download their artwork: {o.artworkName}
          </button>
        </p>
      )}
      {!open && o.priceCents !== null && (
        <p style={{ margin: 0 }}>
          Price: {formatMoney(o.priceCents)}
          {o.status === "approved" && !o.paid && ". Start once their invoice is paid."}
        </p>
      )}
      {o.closedReason && <p style={{ margin: 0 }}>Why: {o.closedReason}</p>}
      {open && !declining && (
        <form
          className="pb-stack"
          aria-label={`Price ${o.title} for ${o.org.name}`}
          onSubmit={(e) => {
            e.preventDefault();
            const cents = toCents(price);
            if (!cents) return act.setError("Enter a price, like 480 or 480.00.");
            void act.run(
              async () => {
                await api(`${path}/price`, { body: { priceCents: cents, note } });
                await reload();
              },
              `Sent ${formatMoney(cents)} to ${o.org.name}. Their owner approves it.`,
            );
          }}
        >
          <div
            className="pb-grid"
            style={{ gridTemplateColumns: "minmax(0, 160px) minmax(0, 1fr)" }}
          >
            <Field
              label="Price ($)"
              inputMode="decimal"
              required
              value={price}
              onChange={(e) => setPrice(e.target.value)}
            />
            <Field
              label="Note they'll see (optional)"
              maxLength={1000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
          <div className="pb-row">
            <button type="submit" className="pb-button" disabled={act.busy || !price}>
              {o.status === "priced" ? "Send a new price" : "Send the price"}
            </button>
            <button type="button" className="pb-link-button" onClick={() => setDeclining(true)}>
              We can&apos;t do this one
            </button>
          </div>
        </form>
      )}
      {open && declining && (
        <form
          className="pb-stack"
          aria-label={`Decline ${o.title}`}
          onSubmit={(e) => {
            e.preventDefault();
            status("declined", "Declined. They can see why.", reason);
          }}
        >
          <TextArea
            label="Why? They'll see this."
            rows={2}
            required
            maxLength={1000}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <div className="pb-row">
            <button
              type="submit"
              className="pb-button pb-button--danger"
              disabled={act.busy || reason.trim().length < 3}
            >
              Decline the order
            </button>
            <button type="button" className="pb-link-button" onClick={() => setDeclining(false)}>
              Go back
            </button>
          </div>
        </form>
      )}
      {o.status === "approved" && o.paid && (
        <div>
          <button
            type="button"
            className="pb-button"
            disabled={act.busy}
            onClick={() => status("in_progress", "Started.")}
          >
            Start it
          </button>
        </div>
      )}
      {o.status === "in_progress" && (
        <div>
          <button
            type="button"
            className="pb-button"
            disabled={act.busy}
            onClick={() => status("done", "Marked done.")}
          >
            Mark it done
          </button>
        </div>
      )}
      <Messages error={act.error} done={act.done} />
    </li>
  );
}

function StudioOrders() {
  const r = useApi<Order[]>("/api/studio/orders");
  const all = r.data ?? [];
  const closed = all.filter((o) => ["done", "declined", "cancelled"].includes(o.status));
  const open = all.filter((o) => !closed.includes(o));
  const n = (f: (o: Order) => boolean) => all.filter(f).length;
  return (
    <Shell>
      <PageHead title="Orders">
        One-time upgrades and merchandise clients asked for. Send a price, they approve it, and you
        start once it&apos;s paid. For a full upgrade, turn the extra tools on from the
        client&apos;s page.
      </PageHead>
      {r.error && <Alert kind="error">{r.error.message}</Alert>}
      {r.data && (
        <div className="pb-stack">
          <div className="d-stats">
            <Stat icon="bill" label="Need a price" value={n((o) => o.status === "requested")} />
            <Stat
              icon="card"
              label="Paid, ready to start"
              value={n((o) => o.status === "approved" && o.paid)}
            />
            <Stat
              icon="clock"
              label="Waiting on the client"
              value={n((o) => o.status === "priced" || (o.status === "approved" && !o.paid))}
            />
            <Stat icon="box" label="Being made" value={n((o) => o.status === "in_progress")} />
          </div>
          {open.length ? (
            <section className="pb-card" aria-labelledby="open-h">
              <h2 id="open-h">Open orders</h2>
              <ul className="pb-list">
                {open.map((o) => (
                  <OrderCard key={o.id} o={o} reload={r.reload} />
                ))}
              </ul>
            </section>
          ) : (
            <EmptyState title="No open orders">
              When a client asks for an upgrade or merchandise, it shows here and you get an email.
            </EmptyState>
          )}
          {closed.length > 0 && (
            <details className="pb-card">
              <summary style={{ cursor: "pointer", fontWeight: 600, minHeight: 28 }}>
                Finished orders ({closed.length})
              </summary>
              <ul className="pb-list">
                {closed.map((o) => (
                  <OrderCard key={o.id} o={o} reload={r.reload} />
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </Shell>
  );
}

export default function Page() {
  return (
    <SessionGate>
      <StudioOrders />
    </SessionGate>
  );
}
