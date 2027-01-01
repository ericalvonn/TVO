"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useState, type FormEvent } from "react";
import { WorkspacePage, useWs } from "@/components/Workspace";
import {
  Alert,
  EmptyState,
  Field,
  Messages,
  Select,
  formatDay,
  formatMoney,
  useAction,
  useApi,
} from "@/components/ui";
import { api } from "@/lib/api";
import {
  INVOICE_STATUS,
  KIND_LABEL,
  type InvoiceDetail,
  type InvoiceList,
  type InvoiceSummary,
} from "@/lib/money";
import { ContactPicker } from "@/components/ContactPicker";
import type { ContactRow } from "@/lib/types";

function NewForm({ onClose }: { onClose: () => void }) {
  const ws = useWs();
  const router = useRouter();
  const act = useAction();
  const [contact, setContact] = useState<ContactRow | null>(null);
  const [kind, setKind] = useState<"invoice" | "estimate">("invoice");
  const [title, setTitle] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!contact) {
      act.setError("Choose who this is for.");
      return;
    }
    void act.run(async () => {
      const d = await api<InvoiceDetail>(`/api/ws/${ws.slug}/invoices`, {
        body: { kind, contactId: contact.id, title },
      });
      router.push(`${ws.base}/invoices/${d.id}`);
    });
  };
  return (
    <form className="pb-card pb-stack" onSubmit={submit} noValidate aria-labelledby="new-h">
      <h2 id="new-h" style={{ margin: 0 }}>
        Start a new {kind}
      </h2>
      <Select
        label="Kind"
        value={kind}
        onChange={(e) => setKind(e.target.value as "invoice" | "estimate")}
      >
        <option value="invoice">Invoice: asks for payment</option>
        <option value="estimate">Estimate: a price for them to accept</option>
      </Select>
      <ContactPicker label="Who it's for" value={contact} onChange={setContact} />
      <Field
        label="Title (optional)"
        hint="For example, Wedding cake or March catering."
        value={title}
        onChange={(e) => setTitle(e.target.value)}
      />
      <Messages error={act.error} done={null} />
      <div className="pb-row">
        <button type="submit" className="pb-button pb-button--accent" disabled={act.busy}>
          Start the {kind}
        </button>
        <button type="button" className="pb-button pb-button--quiet" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function statusBadge(i: InvoiceSummary) {
  if (i.overdue) return <span className="pb-badge pb-badge--warn">Past due</span>;
  const cls =
    i.status === "paid" || i.status === "accepted" ? "pb-badge pb-badge--shared" : "pb-badge";
  return <span className={cls}>{INVOICE_STATUS[i.status]}</span>;
}

function InvoicesPage() {
  const ws = useWs();
  const [filter, setFilter] = useState("");
  const r = useApi<InvoiceList>(`/api/ws/${ws.slug}/invoices${filter}`);
  const [adding, setAdding] = useState(false);
  const d = r.data;
  return (
    <div className="pb-stack">
      <h1>Invoices and estimates</h1>
      {r.error && <Alert kind="error">{r.error.message}</Alert>}
      {d && (
        <>
          {!d.canTakePayments && (
            <Alert kind="info">
              Customers can&apos;t pay online yet.{" "}
              <Link href={`${ws.base}/money`}>Set up payments</Link> to add a pay button to every
              invoice.
            </Alert>
          )}
          <div className="pb-grid">
            <div className="pb-card">
              <p className="pb-muted" style={{ margin: 0 }}>
                Waiting to be paid
              </p>
              <p className="pb-stat">{formatMoney(d.totals.openCents)}</p>
              {d.totals.overdue > 0 && <p style={{ margin: 0 }}>{d.totals.overdue} past due</p>}
            </div>
            <div className="pb-card">
              <p className="pb-muted" style={{ margin: 0 }}>
                Paid this month
              </p>
              <p className="pb-stat">{formatMoney(d.totals.paidThisMonthCents)}</p>
            </div>
          </div>
          {adding ? (
            <NewForm onClose={() => setAdding(false)} />
          ) : (
            <div>
              <button
                type="button"
                className="pb-button pb-button--accent"
                onClick={() => setAdding(true)}
              >
                Start an invoice or estimate
              </button>
            </div>
          )}
          <Select label="Show" value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="">Everything</option>
            <option value="?status=open">Waiting to be paid</option>
            <option value="?status=draft">Drafts</option>
            <option value="?kind=estimate">Estimates</option>
            <option value="?status=paid">Paid</option>
          </Select>
          {d.invoices.length === 0 ? (
            <EmptyState title="Nothing here yet">
              Start an invoice or an estimate, then send it. Customers get a link to see and pay it.
            </EmptyState>
          ) : (
            <table className="pb-table pb-table--stack">
              <thead>
                <tr>
                  <th scope="col">Number</th>
                  <th scope="col">For</th>
                  <th scope="col">Due</th>
                  <th scope="col" className="pb-num">
                    Total
                  </th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {d.invoices.map((i) => (
                  <tr key={i.id}>
                    <td data-label="Number">
                      <Link href={`${ws.base}/invoices/${i.id}`}>
                        {i.number ?? `Draft ${KIND_LABEL[i.kind].toLowerCase()}`}
                      </Link>
                      {i.title && <span className="pb-muted"> · {i.title}</span>}
                    </td>
                    <td data-label="For">{i.contact.name}</td>
                    <td data-label="Due">{i.dueOn ? formatDay(i.dueOn) : "—"}</td>
                    <td data-label="Total" className="pb-num">
                      {formatMoney(i.totalCents)}
                    </td>
                    <td data-label="Status">
                      {i.disputed && (
                        <>
                          <span className="pb-badge pb-badge--warn">Disputed</span>{" "}
                        </>
                      )}
                      {statusBadge(i)}
                      {i.refundedCents > 0 && (
                        <span className="pb-muted"> {formatMoney(i.refundedCents)} refunded</span>
                      )}
                      {i.refunded && <span className="pb-muted"> Payment refunded, due again</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <InvoicesPage />
    </WorkspacePage>
  );
}
