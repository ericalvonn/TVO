"use client";

import Link from "next/link";
import { use, useEffect, useState } from "react";
import { WorkspacePage, useWs } from "@/components/Workspace";
import {
  Alert,
  Messages,
  PageHead,
  Stat,
  formatDate,
  formatMoney,
  useAction,
  useApi,
} from "@/components/ui";
import { ExpensesCard } from "@/components/Expenses";
import { MoneyReceived } from "@/components/MoneyReceived";
import { TaxDates, TaxFolderCard, TaxesCard } from "@/components/Taxes";
import { api } from "@/lib/api";
import type { Expenses, Taxes } from "@/lib/expenses";
import type { InvoiceList, MoneyStatus } from "@/lib/money";

const WHY_OFF = {
  owner: "Payments were switched off here",
  processor: "The connection was removed in Stripe",
  offboarded: "Payments were switched off when this workspace was closed",
};

/** Money out, planning for taxes, and the year's folder. */
function BooksAndTaxes({ onChange }: { onChange: () => void }) {
  const ws = useWs();
  const business = ws.info.org.type !== "nonprofit";
  const [year, setYear] = useState<number | null>(null);
  const [period, setPeriod] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const x = useApi<Expenses>(`/api/orgs/${ws.slug}/expenses${year ? `?year=${year}` : ""}`);
  const t = useApi<Taxes>(
    business ? `/api/orgs/${ws.slug}/taxes${period ? `?period=${period}` : ""}` : null,
  );
  const changed = () => {
    setVersion((v) => v + 1);
    if (business) void t.reload();
    onChange();
  };
  return (
    <div className="d-cols">
      <div className="d-wide pb-stack">
        <ExpensesCard x={x} changed={changed} />
        {x.data && (
          <TaxFolderCard
            years={x.data.years}
            year={x.data.year}
            setYear={setYear}
            version={version}
          />
        )}
      </div>
      {business && (
        <div className="d-narrow pb-stack">
          {x.data && <TaxesCard t={t} today={x.data.today} period={period} setPeriod={setPeriod} />}
          {t.data && <TaxDates t={t.data} />}
        </div>
      )}
    </div>
  );
}

/** The organization's own payment account: where its customers' and donors' money goes. */
function MoneyPage() {
  const ws = useWs();
  const r = useApi<MoneyStatus>(`/api/orgs/${ws.slug}/money`);
  const act = useAction();
  const [received, setReceived] = useState(0);
  const [back, setBack] = useState<string | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    setBack(q.has("connected") ? "connected" : q.has("connect") ? "again" : null);
  }, []);
  // Coming back from the processor: ask where the account stands now.
  useEffect(() => {
    if (back !== "connected" || !r.data?.account || r.data.account.status !== "pending") return;
    if (!r.data.canConnect) return;
    void api(`/api/orgs/${ws.slug}/payments-account/refresh`, { body: {} }).then(
      () => r.reload(),
      () => undefined,
    );
  }, [back, r.data?.account?.status]);
  const m = r.data;
  const a = m?.account && m.account.status !== "disconnected" ? m.account : null;
  const off = m?.account?.status === "disconnected" ? m.account : null;
  const gifts = (n: number) => `${n} monthly ${n === 1 ? "gift" : "gifts"}`;
  const has = (x: string) => ws.info.entitlements.modules.includes(x);
  const invoices = useApi<InvoiceList>(
    ws.manage && has("invoices") ? `/api/ws/${ws.slug}/invoices` : null,
  );
  const t = invoices.data?.totals;
  const connect = () =>
    void act.run(async () => {
      const { url } = await api<{ url: string }>(`/api/orgs/${ws.slug}/payments-account/connect`, {
        body: {},
      });
      window.location.assign(url);
    });
  return (
    <div className="pb-stack">
      <PageHead title="Money">What came in, what you spent, and everything for tax time.</PageHead>
      {r.error && <Alert kind="error">{r.error.message}</Alert>}
      {back === "again" && (
        <Alert kind="info">The setup link expired. Pick up where you left off below.</Alert>
      )}
      {t && (
        <div className="d-stats">
          <Stat
            tone="teal"
            label="Waiting to be paid"
            value={formatMoney(t.openCents)}
            note={t.overdue ? `${t.overdue} past due` : "None past due"}
            href={`${ws.base}/invoices`}
          />
          <Stat
            tone="black"
            label="Paid this month"
            value={formatMoney(t.paidThisMonthCents)}
            note="From invoices"
            href={`${ws.base}/invoices`}
          />
        </div>
      )}
      {ws.manage && (has("invoices") || has("donations")) && (
        <>
          <MoneyReceived key={received} />
          <BooksAndTaxes onChange={() => setReceived((n) => n + 1)} />
        </>
      )}
      {m && (
        <section className="pb-card pb-stack" aria-labelledby="acct-h">
          <h2 id="acct-h" style={{ margin: 0 }}>
            {a?.status === "active" && a.chargesEnabled
              ? "Your payment account is ready"
              : a
                ? "Finish setting up your payment account"
                : off
                  ? "Payments are switched off"
                  : "Set up a payment account"}
          </h2>
          {off && (
            <Alert kind="info">
              {WHY_OFF[off.disconnectReason ?? "owner"]}
              {off.disconnectedAt && ` on ${formatDate(off.disconnectedAt)}`}. Nobody can pay
              online, and earlier payment links are closed.
              {off.monthlyGifts > 0 &&
                ` ${gifts(off.monthlyGifts)} ${off.monthlyGifts === 1 ? "is" : "are"} still charged in your own Stripe account. Stop ${off.monthlyGifts === 1 ? "it" : "them"} ${
                  off.disconnectReason === "processor" ? "" : "on the Donations page or "
                }in your Stripe dashboard.`}
            </Alert>
          )}
          {a?.status === "active" && a.chargesEnabled ? (
            <p style={{ margin: 0 }}>
              Customers can pay invoices
              {m.donations ? " and donors can give" : ""} online. Payouts and refunds are handled in
              your payment processor&apos;s dashboard.
            </p>
          ) : a ? (
            <p style={{ margin: 0 }}>
              The processor still needs a few details before you can take payments. It asks for them
              directly; we never see them.
            </p>
          ) : (
            <p style={{ margin: 0 }}>
              {off && "To take payments again, set them up below. "}You&apos;ll set up an account
              with our payment processor. It asks for your business details and where to send
              payouts.
            </p>
          )}
          <p className="pb-muted" style={{ margin: 0 }}>
            The money goes straight to you. Proof &amp; Batter never holds it, and nobody here sees
            card or bank numbers.
          </p>
          <Messages error={act.error} done={act.done} />
          {m.canConnect ? (
            <div className="pb-row">
              {!(a?.status === "active" && a.chargesEnabled) && (
                <button
                  type="button"
                  className="pb-button pb-button--accent"
                  disabled={act.busy}
                  onClick={connect}
                >
                  {a ? "Finish setting up payments" : "Set up payments"}
                </button>
              )}
              {a && (
                <button
                  type="button"
                  className="pb-button pb-button--quiet"
                  disabled={act.busy}
                  onClick={() =>
                    window.confirm(
                      `Stop taking payments here? Customers and donors won't be able to pay, and payment pages they have open will close.${
                        a.monthlyGifts > 0
                          ? ` ${gifts(a.monthlyGifts)} will keep being charged in your own Stripe account until you stop them on the Donations page.`
                          : ""
                      } You can set it up again later.`,
                    ) &&
                    void act.run(async () => {
                      await api(`/api/orgs/${ws.slug}/payments-account/disconnect`, { body: {} });
                      await r.reload();
                    }, "Payments are switched off.")
                  }
                >
                  Stop taking payments
                </button>
              )}
            </div>
          ) : ws.me.user.isStudioAdmin ? (
            <p style={{ margin: 0 }}>
              You need support access to set this up or change it. It closes after 60 minutes.{" "}
              <Link href={`/studio/orgs/${ws.slug}`}>Open support access</Link>, then come back
              here.
            </p>
          ) : (
            <p className="pb-muted" style={{ margin: 0 }}>
              Only an owner can set this up or change it.
            </p>
          )}
        </section>
      )}
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <MoneyPage />
    </WorkspacePage>
  );
}
