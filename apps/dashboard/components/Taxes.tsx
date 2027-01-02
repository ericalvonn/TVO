"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import type { Rates, TaxFolder, Taxes } from "@/lib/expenses";
import { toCents } from "@/lib/money";
import { Alert, Field, Messages, Select, formatDay, formatMoney, useAction, useApi } from "./ui";
import { useWs } from "./Workspace";

const TAX = { federal: "Federal", state: "State", sales: "Sales tax" } as const;
const MAX = { federal: 60, state: 20, sales: 20, taxableShare: 100 } as const;

function Step({
  label,
  value,
  by,
  max,
  busy,
  onChange,
}: {
  label: string;
  value: number;
  by: number;
  max: number;
  busy: boolean;
  onChange: (v: number) => void;
}) {
  const to = (v: number) => onChange(Math.min(max, Math.max(0, Math.round(v * 100) / 100)));
  return (
    <span className="d-step" role="group" aria-label={label}>
      <button
        type="button"
        aria-label={`Lower ${label}`}
        disabled={busy || value <= 0}
        onClick={() => to(value - by)}
      >
        −
      </button>
      <output>{value}%</output>
      <button
        type="button"
        aria-label={`Raise ${label}`}
        disabled={busy || value >= max}
        onClick={() => to(value + by)}
      >
        +
      </button>
    </span>
  );
}

/** What to keep back for taxes this period, from money in, money out and their own rates. */
export function TaxesCard({
  t,
  today,
  period,
  setPeriod,
}: {
  t: ReturnType<typeof useApi<Taxes>>;
  today: string;
  period: string | null;
  setPeriod: (p: string) => void;
}) {
  const ws = useWs();
  const act = useAction();
  const [form, setForm] = useState<"set_aside" | "paid" | null>(null);
  const [f, setF] = useState({ amount: "", on: today, tax: "federal" });
  const d = t.data;
  if (t.error) return <Alert kind="error">{t.error.message}</Alert>;
  if (!d) return <p role="status">Loading…</p>;
  const rate = (p: Partial<Rates>) => {
    const rates = { ...d.rates, ...p };
    void act.run(async () => {
      await api(`/api/orgs/${ws.slug}/taxes/rates`, { method: "PUT", body: rates });
      await t.reload();
    });
  };
  const kept = d.setAside - d.paid;
  const share = d.total ? Math.min(100, Math.round((d.setAside / d.total) * 100)) : 0;
  const line = (k: "federal" | "state" | "sales", by: number) => (
    <div>
      <dt>{TAX[k]}</dt>
      <dd className="pb-row">
        <Step
          label={`${TAX[k].toLowerCase()} rate`}
          value={d.rates[k]}
          by={by}
          max={MAX[k]}
          busy={act.busy}
          onChange={(v) => rate({ [k]: v })}
        />
        <span style={{ minWidth: "6rem", textAlign: "right" }}>{formatMoney(d[k])}</span>
      </dd>
    </div>
  );
  return (
    <section className="pb-card d-teal pb-stack" aria-labelledby="tax-h">
      <div className="pb-row" style={{ justifyContent: "space-between" }}>
        <h2 id="tax-h" style={{ margin: 0 }}>
          Estimated taxes
        </h2>
        <Select
          label="For"
          value={period ?? d.period.key}
          onChange={(e) => setPeriod(e.target.value)}
        >
          {d.periods.map((p) => (
            <option key={p.key} value={p.key}>
              {p.name} {p.year}
            </option>
          ))}
        </Select>
      </div>
      <p style={{ margin: 0 }} aria-live="polite">
        <span className="pb-stat">{formatMoney(d.total)}</span> {d.period.soFar ? "so far, " : ""}
        due {formatDay(d.period.due)}
      </p>
      <dl className="d-rows">
        <div>
          <dt>Money received</dt>
          <dd>{formatMoney(d.received)}</dd>
        </div>
        <div>
          <dt>Expenses</dt>
          <dd>− {formatMoney(d.spent)}</dd>
        </div>
        <div className="d-sum">
          <dt>Profit</dt>
          <dd>{formatMoney(d.profit)}</dd>
        </div>
        {line("federal", 1)}
        {line("state", 0.5)}
        {line("sales", 0.25)}
        {d.rates.sales > 0 && (
          <div>
            <dt>How much of your sales is taxable</dt>
            <dd>
              <Step
                label="taxable share of sales"
                value={d.rates.taxableShare}
                by={10}
                max={100}
                busy={act.busy}
                onChange={(v) => rate({ taxableShare: v })}
              />
            </dd>
          </div>
        )}
      </dl>
      <div>
        <p style={{ margin: "0 0 6px" }}>
          <strong>{formatMoney(d.setAside)}</strong> set aside
          {d.paid > 0 && <>, {formatMoney(d.paid)} of it paid</>}
          {d.total > d.setAside && <>. {formatMoney(d.total - d.setAside)} to go</>}
        </p>
        <div
          className="pb-meter"
          role="progressbar"
          aria-label="Set aside so far"
          aria-valuenow={share}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <span style={{ width: `${share}%` }} />
        </div>
      </div>
      {d.entries.length > 0 && (
        <ul className="pb-list">
          {d.entries.map((e) => (
            <li key={e.id} className="pb-row" style={{ justifyContent: "space-between" }}>
              <span>
                {e.kind === "paid" ? `Paid, ${TAX[e.tax].toLowerCase()}` : "Set aside"} ·{" "}
                {formatDay(e.on)}
              </span>
              <span className="pb-row">
                {formatMoney(e.amountCents)}
                <button
                  type="button"
                  className="pb-textbutton"
                  disabled={act.busy}
                  onClick={() =>
                    window.confirm(`Remove this ${formatMoney(e.amountCents)} entry?`) &&
                    void act.run(async () => {
                      await api(`/api/orgs/${ws.slug}/taxes/entries/${e.id}`, { method: "DELETE" });
                      await t.reload();
                    })
                  }
                >
                  Remove<span className="pb-sr"> {formatMoney(e.amountCents)}</span>
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <Messages error={act.error} done={null} />
      {form ? (
        <form
          className="pb-stack"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            const amountCents = toCents(f.amount);
            if (!amountCents || amountCents < 1)
              return act.setError("Enter an amount, like 250.00.");
            void act.run(async () => {
              await api(`/api/orgs/${ws.slug}/taxes/entries`, {
                body: { kind: form, tax: f.tax, period: d.period.key, amountCents, on: f.on },
              });
              await t.reload();
              setForm(null);
              setF({ ...f, amount: "" });
            });
          }}
        >
          <div className="pb-grid">
            <Field
              label="Amount"
              inputMode="decimal"
              placeholder="0.00"
              value={f.amount}
              onChange={(e) => setF({ ...f, amount: e.target.value })}
            />
            <Field
              label="Date"
              type="date"
              value={f.on}
              onChange={(e) => setF({ ...f, on: e.target.value })}
            />
            {form === "paid" && (
              <Select
                label="Which tax"
                value={f.tax}
                onChange={(e) => setF({ ...f, tax: e.target.value })}
              >
                {Object.entries(TAX).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
            )}
          </div>
          <div className="pb-row">
            <button type="submit" className="pb-button" disabled={act.busy}>
              Save
            </button>
            <button
              type="button"
              className="pb-button pb-button--quiet"
              onClick={() => setForm(null)}
            >
              Never mind
            </button>
          </div>
        </form>
      ) : (
        <div className="pb-row">
          <button type="button" className="pb-button" onClick={() => setForm("set_aside")}>
            Record money set aside
          </button>
          <button
            type="button"
            className="pb-button pb-button--quiet"
            disabled={kept < 0}
            onClick={() => setForm("paid")}
          >
            Record a tax payment
          </button>
        </div>
      )}
      <p style={{ margin: 0 }}>
        <strong>For planning only.</strong> These numbers aren&apos;t tax advice, and they
        aren&apos;t what you file. See a tax professional for advice and to finalize what you owe.
        State and sales tax rates and due dates depend on where you sell.
      </p>
    </section>
  );
}

export function TaxDates({ t }: { t: Taxes }) {
  return (
    <section className="pb-card" aria-labelledby="dates-h">
      <h2 id="dates-h">Next tax dates</h2>
      <ul className="pb-list">
        {t.dates.map((p) => (
          <li key={p.key}>
            <strong>{formatDay(p.due)}</strong>
            <p className="pb-muted" style={{ margin: 0 }}>
              Federal estimated taxes for {p.name} {p.year}
            </p>
          </li>
        ))}
      </ul>
      <p className="pb-muted" style={{ margin: 0 }}>
        They&apos;re on your calendar too. State and sales tax dates depend on where you sell.
      </p>
    </section>
  );
}

/** Everything for the tax consultant, in one download. */
export function TaxFolderCard({
  years,
  year,
  setYear,
  version,
}: {
  years: number[];
  year: number;
  setYear: (y: number) => void;
  /** Changes when an expense does, so the counts stay right. */
  version: number;
}) {
  const ws = useWs();
  const nonprofit = ws.info.org.type === "nonprofit";
  const { data: d, error } = useApi<TaxFolder>(
    `/api/orgs/${ws.slug}/tax-folder?year=${year}&v=${version}`,
  );
  const n = (c: number, one: string, many: string) => `${c} ${c === 1 ? one : many}`;
  return (
    <section className="pb-card d-black pb-stack" aria-labelledby="folder-h">
      <div className="pb-row" style={{ justifyContent: "space-between" }}>
        <h2 id="folder-h" style={{ margin: 0 }}>
          Your {year} {nonprofit ? "records" : "tax"} folder
        </h2>
        <Select label="Year" value={year} onChange={(e) => setYear(Number(e.target.value))}>
          {years.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </Select>
      </div>
      <p style={{ margin: 0 }}>
        One download with everything your tax consultant needs. Send it to them, or keep it.
      </p>
      {error && <Alert kind="error">{error.message}</Alert>}
      {d && (
        <>
          <ul className="d-how">
            <li>Money received, by month: {formatMoney(d.received)}</li>
            <li>
              {n(d.expenses, "expense", "expenses")} by type: {formatMoney(d.spent)}
            </li>
            <li>{n(d.receipts, "receipt", "receipts")}, named by date, store and amount</li>
            {d.invoices > 0 && <li>{n(d.invoices, "paid invoice", "paid invoices")} as PDFs</li>}
            {nonprofit ? (
              <li>
                A year-end letter for each donor ({d.donors}), to check, print and send yourself
              </li>
            ) : (
              <li>Tax payments you recorded</li>
            )}
          </ul>
          {d.noReceipt.length > 0 && (
            <p style={{ margin: 0 }}>
              {d.noReceipt.length === 1
                ? "1 expense has no receipt yet"
                : `${d.noReceipt.length} expenses have no receipt yet`}
              . You can still download.
            </p>
          )}
          {d.waiting > 0 && (
            <p style={{ margin: 0 }}>
              {n(d.waiting, "receipt", "receipts")} still to check won&apos;t be in it until you
              save {d.waiting === 1 ? "it" : "them"}.
            </p>
          )}
          <div>
            <a
              className="pb-button pb-button--accent"
              href={`/api/orgs/${ws.slug}/tax-folder/download?year=${year}`}
              download
            >
              Download the {year} folder
            </a>
          </div>
        </>
      )}
    </section>
  );
}
