"use client";

import Link from "next/link";
import { use, useRef, useState } from "react";
import { WorkspacePage, useWs } from "@/components/Workspace";
import {
  Alert,
  Checkbox,
  Field,
  Messages,
  PageHead,
  Select,
  TextArea,
  Toggle,
  formatDay,
  formatMoney,
  useAction,
  useApi,
} from "@/components/ui";
import { api, ApiFailure } from "@/lib/api";
import { MERCH, orderStatus, sendArtwork, type Order, type OrderPage } from "@/lib/orders";
import { isoDay } from "@/lib/scheduling";

const whole = (c: number) => formatMoney(c).replace(/\.00$/, "");
const range = (low: number, high: number | null) =>
  high === null
    ? `from ${whole(low)}`
    : high === low
      ? whole(low)
      : `${whole(low)} to ${whole(high)}`;

function Upgrade({ d, onSent }: { d: OrderPage; onSent: () => void }) {
  const ws = useWs();
  const act = useAction();
  const [how, setHow] = useState<"full" | "part">(d.fullUpgrade ? "full" : "part");
  const [picks, setPicks] = useState<string[]>([]);
  const [details, setDetails] = useState("");
  const chosen = d.pieces.filter((p) => picks.includes(p.code));
  const low = chosen.reduce((n, p) => n + p.lowCents, 0);
  const high = chosen.some((p) => p.highCents === null)
    ? null
    : chosen.reduce((n, p) => n + p.highCents!, 0);
  return (
    <form
      className="pb-card pb-stack d-wide"
      aria-labelledby="up-h"
      onSubmit={(e) => {
        e.preventDefault();
        if (how === "part" && !picks.length) return act.setError("Pick at least one piece.");
        void act.run(async () => {
          await api(`/api/orgs/${ws.slug}/orders`, {
            body:
              how === "full"
                ? { kind: "full_upgrade", details }
                : { kind: "partial_upgrade", productCodes: picks, details },
          });
          setPicks([]);
          setDetails("");
          onSent();
        }, "Sent. We'll come back with a price. Nothing is charged until the owner approves it.");
      }}
    >
      <div className="pb-row" style={{ justifyContent: "space-between" }}>
        <h2 id="up-h" style={{ margin: 0 }}>
          A one-time upgrade
        </h2>
        {d.fullUpgrade && (
          <Toggle
            label="How much of an upgrade"
            value={how}
            options={[
              ["full", "Full"],
              ["part", "Partial"],
            ]}
            onChange={setHow}
          />
        )}
      </div>
      {how === "full" && d.fullUpgrade ? (
        <div className="pb-card pb-card--cream">
          <h3>Everything in {d.fullUpgrade.planName}, for one project</h3>
          <p style={{ margin: 0 }}>
            You&apos;re on {d.fullUpgrade.currentPlan}. For one month you get what{" "}
            {d.fullUpgrade.planName} includes, with {d.fullUpgrade.studioHours} hours of studio
            time. Your plan doesn&apos;t change. Tell us about the project and we&apos;ll send a
            price.
          </p>
        </div>
      ) : (
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
          <legend style={{ fontWeight: 600 }}>Pick only what you need</legend>
          <ul className="pb-list">
            {d.pieces.map((p) => (
              <li
                key={p.code}
                className="pb-row"
                style={{ justifyContent: "space-between", padding: "4px 0" }}
              >
                <Checkbox
                  label={p.name}
                  checked={picks.includes(p.code)}
                  onChange={(e) =>
                    setPicks((v) =>
                      e.target.checked ? [...v, p.code] : v.filter((c) => c !== p.code),
                    )
                  }
                />
                <span className="pb-muted">{range(p.lowCents, p.highCents)}</span>
              </li>
            ))}
          </ul>
          <p aria-live="polite" style={{ margin: "12px 0 0" }}>
            {chosen.length ? (
              <>
                <strong>About {range(low, high)}</strong> for {chosen.length}{" "}
                {chosen.length === 1 ? "piece" : "pieces"}
              </>
            ) : (
              "Nothing picked yet"
            )}
          </p>
        </fieldset>
      )}
      <TextArea
        label="What is it for?"
        hint="What you're making, who it's for, and when you need it."
        rows={3}
        maxLength={5000}
        value={details}
        onChange={(e) => setDetails(e.target.value)}
      />
      <Messages error={act.error} done={act.done} />
      <div>
        <button type="submit" className="pb-button" disabled={act.busy}>
          Ask for a price
        </button>
      </div>
    </form>
  );
}

function Merchandise({ onSent }: { onSent: () => void }) {
  const ws = useWs();
  const act = useAction();
  const file = useRef<HTMLInputElement>(null);
  const [f, setF] = useState({ merchType: "shirts", quantity: "", neededOn: "", details: "" });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF((v) => ({ ...v, [k]: e.target.value }));
  return (
    <form
      className="pb-card pb-stack d-narrow d-teal"
      aria-labelledby="merch-h"
      onSubmit={(e) => {
        e.preventDefault();
        void act.run(async () => {
          const art = file.current?.files?.[0];
          if (art && art.size > 10 * 1024 * 1024)
            throw new ApiFailure(413, "too_large", "Your artwork can be up to 10 MB.");
          const { id } = await api<{ id: string }>(`/api/orgs/${ws.slug}/orders`, {
            body: {
              kind: "merchandise",
              merchType: f.merchType,
              quantity: Number(f.quantity),
              neededOn: f.neededOn || null,
              details: f.details,
            },
          });
          setF((v) => ({ ...v, quantity: "", neededOn: "", details: "" }));
          if (file.current) file.current.value = "";
          let uploaded = true;
          // The order is already in: a failed upload mustn't read as a failed order.
          if (art)
            await sendArtwork(ws.slug, id, art).catch(() => {
              uploaded = false;
            });
          onSent();
          return uploaded
            ? "Sent. We'll come back with a price and a date."
            : "Your order is in, but the artwork didn't upload. Add it under Your orders.";
        });
      }}
    >
      <h2 id="merch-h" style={{ margin: 0 }}>
        Merchandise
      </h2>
      <p style={{ margin: 0 }}>Made for you, with your logo on it.</p>
      <Select label="What do you need?" value={f.merchType} onChange={set("merchType")}>
        {Object.entries(MERCH).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </Select>
      <Field
        label="How many?"
        type="number"
        min={1}
        max={100000}
        required
        value={f.quantity}
        onChange={set("quantity")}
      />
      <Field
        label="Needed by (optional)"
        type="date"
        min={isoDay(ws.info.org.timezone)}
        value={f.neededOn}
        onChange={set("neededOn")}
      />
      <TextArea
        label="Colors, sizes and where the logo goes"
        rows={3}
        maxLength={5000}
        value={f.details}
        onChange={set("details")}
      />
      <div className="pb-field">
        <label htmlFor="merch-art">Your artwork (optional)</label>
        <span className="pb-hint" id="merch-art-hint">
          An image or PDF, up to 10 MB.
        </span>
        <input
          id="merch-art"
          ref={file}
          type="file"
          className="pb-input"
          aria-describedby="merch-art-hint"
        />
      </div>
      <Messages error={act.error} done={act.done} />
      <div>
        <button type="submit" className="pb-button" disabled={act.busy || !f.quantity}>
          Ask for an invoice
        </button>
      </div>
    </form>
  );
}

function OrderRow({
  o,
  canApprove,
  reload,
}: {
  o: Order;
  canApprove: boolean;
  reload: () => Promise<void>;
}) {
  const ws = useWs();
  const act = useAction();
  const st = orderStatus(o);
  const path = `/api/orgs/${ws.slug}/orders/${o.id}`;
  const waiting = o.status === "requested" || o.status === "priced";
  const answer = (approve: boolean) =>
    void act.run(
      async () => {
        await api(`${path}/answer`, {
          body: { approve, priceCents: approve ? o.priceCents : null },
        });
        await reload();
      },
      approve ? "Approved. Your invoice is on its way, and we start once it's paid." : "Declined.",
    );
  return (
    <li className="pb-stack">
      <div className="pb-row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
        <div style={{ minWidth: 0, flex: "1 1 260px" }}>
          <strong>{o.title}</strong>
          <p className="pb-muted" style={{ margin: 0 }}>
            Asked {formatDay(o.createdAt)}
            {o.neededOn && `, needed by ${formatDay(o.neededOn)}`}
            {o.priceCents !== null && `, ${whole(o.priceCents)}`}
          </p>
        </div>
        <span
          className={`pb-badge${st.tone === "warn" ? " pb-badge--warn" : st.tone === "good" ? " pb-badge--shared" : ""}`}
        >
          {st.text}
        </span>
      </div>
      {o.details && <p style={{ margin: 0, whiteSpace: "pre-wrap" }}>{o.details}</p>}
      {o.priceNote && <p style={{ margin: 0 }}>From the studio: {o.priceNote}</p>}
      {o.closedReason && <p style={{ margin: 0 }}>Why: {o.closedReason}</p>}
      {o.status === "approved" && !o.paid && (
        <p style={{ margin: 0 }}>
          <Link href={`${ws.base}/billing`}>Pay the invoice on Plan and billing</Link> and we start.
        </p>
      )}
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
            Your artwork: {o.artworkName}
          </button>
        </p>
      )}
      {o.status === "priced" && !canApprove && (
        <p className="pb-muted" style={{ margin: 0 }}>
          The owner approves the price.
        </p>
      )}
      {waiting && (
        <div className="pb-row">
          {o.status === "priced" && canApprove && (
            <>
              <button
                type="button"
                className="pb-button"
                disabled={act.busy}
                onClick={() =>
                  window.confirm(
                    `Approve ${whole(o.priceCents!)} for “${o.title}”? We'll send the invoice.`,
                  ) && answer(true)
                }
              >
                Approve {whole(o.priceCents!)}
              </button>
              <button
                type="button"
                className="pb-button pb-button--quiet"
                disabled={act.busy}
                onClick={() => window.confirm(`Decline “${o.title}”?`) && answer(false)}
              >
                No thanks
              </button>
            </>
          )}
          <label className="pb-button pb-button--quiet" style={{ position: "relative" }}>
            {o.artworkName ? "Replace the artwork" : "Add artwork"}
            <input
              type="file"
              style={{
                position: "absolute",
                inset: 0,
                width: "100%",
                opacity: 0,
                cursor: "pointer",
              }}
              onChange={(e) => {
                const a = e.target.files?.[0];
                e.target.value = "";
                if (a)
                  void act.run(async () => {
                    await sendArtwork(ws.slug, o.id, a);
                    await reload();
                  }, "Artwork added.");
              }}
            />
          </label>
          <button
            type="button"
            className="pb-link-button"
            disabled={act.busy}
            onClick={() =>
              window.confirm(`Cancel “${o.title}”?`) &&
              void act.run(async () => {
                await api(`${path}/cancel`, { body: {} });
                await reload();
              }, "Cancelled.")
            }
          >
            Cancel this order
          </button>
        </div>
      )}
      <Messages error={act.error} done={act.done} />
    </li>
  );
}

function Orders() {
  const ws = useWs();
  const r = useApi<OrderPage>(ws.manage ? `/api/orgs/${ws.slug}/orders` : null);
  const d = r.data;
  return (
    <>
      <PageHead title="Order from Proof & Batter">
        One-time upgrades and merchandise, made for you by our studio. Asking is free: you see the
        price before anything is charged.
      </PageHead>
      {!ws.manage && <Alert kind="info">Owners and managers place orders.</Alert>}
      {r.error && <Alert kind="error">{r.error.message}</Alert>}
      {d && (
        <div className="pb-stack">
          <div className="d-cols" style={{ alignItems: "flex-start" }}>
            <Upgrade d={d} onSent={() => void r.reload()} />
            <Merchandise onSent={() => void r.reload()} />
          </div>
          <section className="pb-card" aria-labelledby="orders-h">
            <h2 id="orders-h">Your orders</h2>
            {d.orders.length ? (
              <ul className="pb-list">
                {d.orders.map((o) => (
                  <OrderRow key={o.id} o={o} canApprove={d.canApprove} reload={r.reload} />
                ))}
              </ul>
            ) : (
              <p className="pb-muted" style={{ margin: 0 }}>
                Nothing ordered yet. What you ask for shows here with its price and where it stands.
              </p>
            )}
          </section>
          <section className="pb-card pb-stack d-black" aria-labelledby="plan-h">
            <h2 id="plan-h" style={{ margin: 0 }}>
              Want more every month instead?
            </h2>
            <p style={{ margin: 0 }}>
              {d.fullUpgrade
                ? `Moving up to ${d.fullUpgrade.planName} adds its tools and studio time for good.`
                : "You're on our biggest plan. Ask us if you need something it doesn't cover."}
            </p>
            <div>
              <Link className="pb-button" href={`${ws.base}/studio-work`}>
                Ask us about {d.fullUpgrade ? "changing your plan" : "it"}
              </Link>
            </div>
          </section>
        </div>
      )}
    </>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <Orders />
    </WorkspacePage>
  );
}
