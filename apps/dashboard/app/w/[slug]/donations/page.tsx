"use client";

import Link from "next/link";
import { use, useState, type FormEvent } from "react";
import { WorkspacePage, useWs } from "@/components/Workspace";
import {
  Alert,
  EmptyState,
  Field,
  Messages,
  Select,
  TextArea,
  formatDay,
  formatMoney,
  useAction,
  useApi,
} from "@/components/ui";
import { api } from "@/lib/api";
import { toCents, today, type Donations } from "@/lib/money";

const METHOD: Record<string, string> = {
  card: "Online",
  online: "Online",
  check: "Check",
  cash: "Cash",
  other: "Other",
};

function OfflineGift({ onDone }: { onDone: () => void }) {
  const ws = useWs();
  const act = useAction();
  const [f, setF] = useState({
    name: "",
    email: "",
    amount: "",
    method: "check",
    fund: "",
    note: "",
    receivedOn: today(),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void act.run(
      async () => {
        await api(`/api/ws/${ws.slug}/donations`, {
          body: { ...f, amountCents: toCents(f.amount) ?? 0 },
        });
        setF({ ...f, name: "", email: "", amount: "", note: "" });
        onDone();
      },
      f.email ? "Recorded. A receipt is on its way." : "Recorded.",
    );
  };
  return (
    <form className="pb-card pb-stack" onSubmit={submit} noValidate aria-labelledby="offline-h">
      <h2 id="offline-h" style={{ margin: 0 }}>
        Record a check or cash gift
      </h2>
      <div className="pb-grid">
        <Field
          label="Who gave it"
          required
          value={f.name}
          onChange={(e) => setF({ ...f, name: e.target.value })}
        />
        <Field
          label="Email for the receipt (optional)"
          type="email"
          value={f.email}
          onChange={(e) => setF({ ...f, email: e.target.value })}
        />
      </div>
      <div className="pb-grid">
        <Field
          label="Amount ($)"
          inputMode="decimal"
          required
          value={f.amount}
          onChange={(e) => setF({ ...f, amount: e.target.value })}
        />
        <Select
          label="How"
          value={f.method}
          onChange={(e) => setF({ ...f, method: e.target.value })}
        >
          <option value="check">Check</option>
          <option value="cash">Cash</option>
          <option value="other">Other</option>
        </Select>
        <Field
          label="Received"
          type="date"
          max={today()}
          value={f.receivedOn}
          onChange={(e) => setF({ ...f, receivedOn: e.target.value })}
        />
      </div>
      <Field
        label="Fund (optional)"
        value={f.fund}
        onChange={(e) => setF({ ...f, fund: e.target.value })}
      />
      <TextArea
        label="Note"
        rows={2}
        hint="Don't write check, card or bank numbers."
        value={f.note}
        onChange={(e) => setF({ ...f, note: e.target.value })}
      />
      <Messages error={act.error} done={act.done} />
      <div>
        <button type="submit" className="pb-button pb-button--accent" disabled={act.busy}>
          Record the gift
        </button>
      </div>
    </form>
  );
}

function DonationsPage() {
  const ws = useWs();
  const r = useApi<Donations>(`/api/ws/${ws.slug}/donations`);
  const act = useAction();
  const d = r.data;
  const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "https://API_HOST";
  return (
    <div className="pb-stack">
      <h1>Gifts</h1>
      {r.error && <Alert kind="error">{r.error.message}</Alert>}
      {d && (
        <>
          <div className="pb-grid">
            <div className="pb-card">
              <p className="pb-muted" style={{ margin: 0 }}>
                This year
              </p>
              <p className="pb-stat">{formatMoney(d.totals.thisYearCents)}</p>
              <p style={{ margin: 0 }}>
                from {d.totals.donorsThisYear} {d.totals.donorsThisYear === 1 ? "donor" : "donors"}
              </p>
            </div>
            <div className="pb-card">
              <p className="pb-muted" style={{ margin: 0 }}>
                This month
              </p>
              <p className="pb-stat">{formatMoney(d.totals.thisMonthCents)}</p>
            </div>
            <div className="pb-card">
              <p className="pb-muted" style={{ margin: 0 }}>
                Monthly givers
              </p>
              <p className="pb-stat">{formatMoney(d.totals.monthlyCents)}</p>
              <p style={{ margin: 0 }}>a month</p>
            </div>
          </div>

          {!d.canTakeGiftsOnline ? (
            <Alert kind="info">
              Online giving is off until payments are set up.{" "}
              <Link href={`${ws.base}/money`}>Set up payments</Link>
            </Alert>
          ) : (
            <div className="pb-field">
              <label htmlFor="embed">Giving form for your website</label>
              <span className="pb-hint">
                Paste this where you want the giving form. Donors finish on a secure payment page.
              </span>
              <textarea
                id="embed"
                className="pb-textarea"
                readOnly
                rows={2}
                value={`<div data-pb-donate data-org="${ws.slug}"></div>\n<script src="${apiUrl}/widgets/donate.js" async></script>`}
              />
            </div>
          )}

          <OfflineGift onDone={() => void r.reload()} />

          <section aria-labelledby="gifts-h" className="pb-stack">
            <h2 id="gifts-h">Recent gifts</h2>
            {d.gifts.length === 0 ? (
              <EmptyState title="No gifts yet" />
            ) : (
              <table className="pb-table pb-table--stack">
                <thead>
                  <tr>
                    <th scope="col">Received</th>
                    <th scope="col">From</th>
                    <th scope="col" className="pb-num">
                      Amount
                    </th>
                    <th scope="col">How</th>
                    <th scope="col">Receipt</th>
                  </tr>
                </thead>
                <tbody>
                  {d.gifts.map((g) => (
                    <tr key={g.id}>
                      <td data-label="Received">{g.receivedOn ? formatDay(g.receivedOn) : "—"}</td>
                      <td data-label="From">
                        {g.contactId ? (
                          <Link href={`${ws.base}/contacts/${g.contactId}`}>{g.donorName}</Link>
                        ) : (
                          g.donorName
                        )}
                        {g.anonymous && (
                          <span className="pb-badge" style={{ marginLeft: 6 }}>
                            Anonymous
                          </span>
                        )}
                        {g.fund && <span className="pb-muted"> · {g.fund}</span>}
                      </td>
                      <td data-label="Amount" className="pb-num">
                        {formatMoney(g.amountCents)}
                        {g.status === "refunded"
                          ? " (refunded)"
                          : g.refundedCents > 0 && ` (${formatMoney(g.refundedCents)} refunded)`}
                        {g.disputed && (
                          <span className="pb-badge pb-badge--warn" style={{ marginLeft: 6 }}>
                            Disputed
                          </span>
                        )}
                      </td>
                      <td data-label="How">
                        {g.monthly ? "Monthly" : (METHOD[g.method] ?? g.method)}
                      </td>
                      <td data-label="Receipt">
                        {g.receiptNumber ?? "—"}
                        {g.receiptNumber && !g.receiptSent && g.donorEmail && (
                          <span className="pb-muted"> (sending)</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section aria-labelledby="monthly-h" className="pb-stack">
            <h2 id="monthly-h">Monthly gifts</h2>
            <Messages error={act.error} done={act.done} />
            {d.monthly.length === 0 ? (
              <EmptyState title="No monthly gifts yet" />
            ) : (
              <ul className="pb-list">
                {d.monthly.map((m) => (
                  <li key={m.id} className="pb-row" style={{ justifyContent: "space-between" }}>
                    <span>
                      <strong>{m.donorName}</strong>: {formatMoney(m.amountCents)} a month
                      {m.fund && ` for ${m.fund}`}{" "}
                      <span className="pb-muted">
                        {m.status === "active"
                          ? m.startedAt
                            ? `since ${formatDay(m.startedAt)}`
                            : ""
                          : `stopped ${m.cancelledAt ? formatDay(m.cancelledAt) : ""}`}
                      </span>
                    </span>
                    {m.status === "active" && (
                      <button
                        type="button"
                        className="pb-link-button"
                        disabled={act.busy}
                        onClick={() =>
                          window.confirm(
                            `Stop ${m.donorName}'s monthly gift? No more charges will be made.`,
                          ) &&
                          void act.run(async () => {
                            await api(`/api/ws/${ws.slug}/recurring-donations/${m.id}/stop`, {
                              body: {},
                            });
                            await r.reload();
                          }, "Stopped.")
                        }
                      >
                        Stop {m.donorName}&apos;s monthly gift
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <DonationsPage />
    </WorkspacePage>
  );
}
