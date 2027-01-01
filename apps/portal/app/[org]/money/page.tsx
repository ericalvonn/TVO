"use client";

import { use } from "react";
import { NotConnected, PortalPage, usePortal } from "@/lib/portal";
import { STATUS, day, money, type MyMoney } from "@/lib/money";

function Money({ slug, orgName }: { slug: string; orgName: string }) {
  const { data, error } = usePortal<MyMoney>(slug, `/api/portal/${slug}/money`);
  if (error?.status === 404) return <NotConnected name={orgName} />;
  if (error)
    return (
      <div className="pb-alert pb-alert--error" role="alert">
        {error.message}
      </div>
    );
  if (!data) return <p role="status">Loading…</p>;
  return (
    <div className="pb-stack">
      <h1>Invoices, receipts and gifts</h1>
      <section aria-labelledby="h-inv" className="pb-stack">
        <h2 id="h-inv">Invoices and estimates</h2>
        {data.invoices.length === 0 ? (
          <p className="pb-muted">Nothing from {orgName} yet.</p>
        ) : (
          <ul className="pb-list">
            {data.invoices.map((i) => (
              <li key={i.id} className="pb-row" style={{ justifyContent: "space-between" }}>
                <span>
                  <a href={i.link}>
                    {i.kind === "estimate" ? "Estimate" : "Invoice"} {i.number}
                  </a>
                  {i.title && ` · ${i.title}`}
                  <br />
                  <span className="pb-muted">
                    {money(i.totalCents)}
                    {i.refundedCents > 0 && `, ${money(i.refundedCents)} refunded`}
                    {i.status === "sent" && i.dueOn && i.kind !== "estimate"
                      ? `, due ${day(i.dueOn)}`
                      : ""}
                  </span>
                </span>
                <span className={i.overdue ? "pb-badge pb-badge--warn" : "pb-badge"}>
                  {i.overdue
                    ? "Past due"
                    : i.kind === "estimate" && i.status === "sent"
                      ? "Waiting for your answer"
                      : STATUS[i.status]}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="pb-muted" style={{ margin: 0 }}>
          Paid invoices show their receipt when you open them. A receipt was also emailed to you.
        </p>
      </section>
      {(data.gifts.length > 0 || data.monthly.length > 0) && (
        <section aria-labelledby="h-gifts" className="pb-stack">
          <h2 id="h-gifts">Your gifts</h2>
          {data.monthly.map((m) => (
            <p key={m.id} className="pb-card pb-card--cream" style={{ margin: 0 }}>
              You give {money(m.amountCents)} a month{m.fund ? ` to ${m.fund}` : ""}
              {m.startedAt ? `, since ${day(m.startedAt)}` : ""}. Thank you. To change or stop it,
              contact {orgName}.
            </p>
          ))}
          <table className="pb-table pb-table--stack">
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Amount</th>
                <th scope="col">Receipt</th>
              </tr>
            </thead>
            <tbody>
              {data.gifts.map((g) => (
                <tr key={g.id}>
                  <td data-label="Date">{g.receivedOn ? day(g.receivedOn) : "—"}</td>
                  <td data-label="Amount">
                    {money(g.amountCents)}
                    {g.fund && ` · ${g.fund}`}
                    {g.monthly && " · monthly"}
                    {g.status === "refunded"
                      ? " (refunded)"
                      : g.refundedCents > 0 && ` (${money(g.refundedCents)} refunded)`}
                  </td>
                  <td data-label="Receipt">{g.receiptNumber ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="pb-muted" style={{ margin: 0 }}>
            Keep your emailed receipts for your records. Ask a tax professional how gifts affect
            your taxes.
          </p>
        </section>
      )}
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ org: string }> }) {
  const { org } = use(params);
  return <PortalPage slug={org}>{(o) => <Money slug={org} orgName={o.name} />}</PortalPage>;
}
