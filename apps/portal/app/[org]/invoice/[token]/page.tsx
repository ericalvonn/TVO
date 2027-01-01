"use client";

import { use, useEffect, useState } from "react";
import { PortalError, call } from "@/lib/portal";
import { PublicPage } from "@/lib/public";
import { day, money } from "@/lib/money";

interface Shown {
  orgName: string;
  kind: "invoice" | "estimate" | "deposit";
  number: string;
  title: string;
  memo: string;
  status: "sent" | "paid" | "void" | "accepted" | "declined";
  subtotalCents: number;
  discountCents: number;
  totalCents: number;
  amountPaidCents: number;
  refundedCents: number;
  issuedOn: string | null;
  dueOn: string | null;
  paidAt: string | null;
  customerName: string;
  canPay: boolean;
  lines: { description: string; quantity: number; unitCents: number; amountCents: number }[];
}

function Invoice({ token }: { token: string }) {
  const [v, setV] = useState<Shown | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [paid, setPaid] = useState(false);
  const load = () =>
    call<Shown>(`/api/public/invoices/${encodeURIComponent(token)}`).then(setV, (e) =>
      setError(
        e instanceof PortalError && e.status === 404
          ? "This link isn't valid. Use the link in the email you were sent."
          : "We couldn't load this page. Please try again.",
      ),
    );
  useEffect(() => {
    setPaid(new URLSearchParams(window.location.search).has("paid"));
    void load();
  }, [token]);
  // Back from the payment page: the payment is confirmed by the processor a moment later.
  useEffect(() => {
    if (!paid || !v || v.status === "paid") return;
    const t = window.setTimeout(() => void load(), 3000);
    return () => window.clearTimeout(t);
  }, [paid, v?.status]);

  if (error)
    return (
      <div className="pb-alert pb-alert--error" role="alert">
        {error}
      </div>
    );
  if (!v) return <p role="status">Loading…</p>;
  const label =
    v.kind === "estimate" ? "Estimate" : v.kind === "deposit" ? "Deposit invoice" : "Invoice";
  const due = v.totalCents - v.amountPaidCents;
  const pay = async () => {
    setBusy(true);
    setNote(null);
    try {
      const { url } = await call<{ url: string }>(
        `/api/public/invoices/${encodeURIComponent(token)}/pay`,
        {},
      );
      window.location.assign(url);
    } catch (e) {
      setNote(e instanceof PortalError ? e.message : "Something went wrong. Please try again.");
      setBusy(false);
    }
  };
  const answer = async (accept: boolean) => {
    setBusy(true);
    setNote(null);
    try {
      await call(`/api/public/invoices/${encodeURIComponent(token)}/answer`, { accept });
      await load();
    } catch (e) {
      setNote(e instanceof PortalError ? e.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="pb-stack">
      <p className="pb-eyebrow" style={{ margin: 0 }}>
        {label} {v.number} from {v.orgName}
      </p>
      <h1 style={{ margin: 0 }}>{v.title || `${label} ${v.number}`}</h1>
      <p style={{ margin: 0 }}>
        For {v.customerName}
        {v.issuedOn && ` · ${day(v.issuedOn)}`}
      </p>
      {v.status === "paid" && (
        <div className="pb-alert pb-alert--success" role="status">
          Paid in full{v.paidAt ? ` on ${day(v.paidAt)}` : ""}. Thank you. This page is your
          receipt.
        </div>
      )}
      {paid && v.status !== "paid" && (
        <div className="pb-alert pb-alert--info" role="status">
          Thank you. We&apos;re waiting for the payment to be confirmed. This page updates on its
          own.
        </div>
      )}
      {v.status === "void" && (
        <div className="pb-alert pb-alert--info" role="status">
          {v.orgName} cancelled this {label.toLowerCase()}. Nothing is due.
        </div>
      )}
      {v.status === "accepted" && (
        <div className="pb-alert pb-alert--success" role="status">
          Accepted. {v.orgName} will be in touch about next steps.
        </div>
      )}
      {v.status === "declined" && (
        <div className="pb-alert pb-alert--info" role="status">
          Declined. If that was a mistake, contact {v.orgName}.
        </div>
      )}
      <div className="pb-card">
        <table className="pb-table pb-table--stack">
          <thead>
            <tr>
              <th scope="col">Description</th>
              <th scope="col">Quantity</th>
              <th scope="col">Amount</th>
            </tr>
          </thead>
          <tbody>
            {v.lines.map((l, n) => (
              <tr key={n}>
                <td data-label="Description">{l.description}</td>
                <td data-label="Quantity">
                  {l.quantity} × {money(l.unitCents)}
                </td>
                <td data-label="Amount">{money(l.amountCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div style={{ margin: "16px 0 0" }}>
          {v.discountCents > 0 && (
            <p style={{ margin: 0 }}>
              Subtotal {money(v.subtotalCents)} · discount −{money(v.discountCents)}
            </p>
          )}
          <p style={{ margin: "4px 0 0", fontSize: "1.25rem" }}>
            <strong>Total {money(v.totalCents)}</strong>
          </p>
          {v.amountPaidCents > 0 && v.status !== "paid" && (
            <p style={{ margin: 0 }}>
              Paid so far {money(v.amountPaidCents)} · left to pay {money(due)}
            </p>
          )}
          {v.refundedCents > 0 && (
            <p style={{ margin: 0 }}>{money(v.refundedCents)} was refunded to you.</p>
          )}
          {v.dueOn && v.status === "sent" && v.kind !== "estimate" && (
            <p style={{ margin: 0 }}>Due {day(v.dueOn)}</p>
          )}
        </div>
        {v.memo && <p style={{ marginBottom: 0 }}>{v.memo}</p>}
      </div>
      {note && (
        <div className="pb-alert pb-alert--error" role="alert">
          {note}
        </div>
      )}
      {v.status === "sent" &&
        v.kind !== "estimate" &&
        (v.canPay ? (
          <div className="pb-stack">
            <div>
              <button
                type="button"
                className="pb-button pb-button--accent"
                disabled={busy}
                onClick={() => void pay()}
              >
                {busy ? "Opening the payment page…" : `Pay ${money(due)}`}
              </button>
            </div>
            <p className="pb-muted" style={{ margin: 0 }}>
              You&apos;ll pay on a secure payment page. {v.orgName} never sees your card number.
            </p>
          </div>
        ) : (
          <p>To pay, contact {v.orgName}.</p>
        ))}
      {v.status === "sent" && v.kind === "estimate" && (
        <div className="pb-row">
          <button
            type="button"
            className="pb-button pb-button--accent"
            disabled={busy}
            onClick={() => void answer(true)}
          >
            Accept the estimate
          </button>
          <button
            type="button"
            className="pb-button pb-button--quiet"
            disabled={busy}
            onClick={() => void answer(false)}
          >
            Decline it
          </button>
        </div>
      )}
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ org: string; token: string }> }) {
  const { org, token } = use(params);
  return <PublicPage slug={org}>{() => <Invoice token={token} />}</PublicPage>;
}
