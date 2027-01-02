"use client";

import { useEffect, useState, type FormEvent } from "react";
import { ApiFailure, api } from "@/lib/api";
import type { Entry, Expenses } from "@/lib/expenses";
import { dollars, toCents } from "@/lib/money";
import { shrinkPhoto, upload } from "@/lib/upload";
import { FilePick } from "./FilePick";
import {
  Alert,
  Field,
  Messages,
  Select,
  formatDay,
  formatMoney,
  useAction,
  type useApi,
} from "./ui";
import { useWs } from "./Workspace";

type Loaded = ReturnType<typeof useApi<Expenses>>;

const openReceipt = async (slug: string, id: string) => {
  const { url } = await api<{ url: string }>(`/api/orgs/${slug}/receipts/${id}`);
  window.location.assign(url);
};

/** What, how much, when and what type. Used to add, to check a receipt, and to fix. */
function EntryForm({
  data,
  entry,
  kind,
  save,
  onDone,
  children,
}: {
  data: Expenses;
  entry?: Entry;
  kind: Entry["kind"];
  save: string;
  onDone: (added: boolean) => Promise<unknown> | void;
  children?: React.ReactNode;
}) {
  const ws = useWs();
  const act = useAction();
  const types = kind === "expense" ? data.categories : data.incomeTypes;
  const [f, setF] = useState({
    what: entry?.what ?? "",
    amount: entry?.amountCents ? dollars(entry.amountCents) : "",
    on: entry?.on ?? data.today,
    category: entry && entry.category in types ? entry.category : Object.keys(types)[0]!,
    note: entry?.note ?? "",
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF({ ...f, [k]: e.target.value });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const amountCents = toCents(f.amount);
    if (!f.what.trim()) return act.setError("Say what it was for.");
    if (!amountCents || amountCents < 1) return act.setError("Enter an amount, like 64.10.");
    void act.run(async () => {
      const body = {
        kind,
        what: f.what,
        amountCents,
        on: f.on,
        category: f.category,
        note: f.note,
      };
      await api(`/api/orgs/${ws.slug}/expenses${entry ? `/${entry.id}` : ""}`, {
        method: entry ? "PUT" : "POST",
        body,
      });
      await onDone(true);
    });
  };
  return (
    <form className="pb-stack" onSubmit={submit} noValidate>
      <div className="pb-grid">
        <Field
          label={kind === "expense" ? "What or where" : "What it was for"}
          required
          maxLength={160}
          value={f.what}
          onChange={set("what")}
        />
        <Field
          label="Amount"
          inputMode="decimal"
          placeholder="0.00"
          required
          value={f.amount}
          onChange={set("amount")}
        />
        <Field label="Date" type="date" required value={f.on} onChange={set("on")} />
        <Select label="Type" value={f.category} onChange={set("category")}>
          {Object.entries(types).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
      </div>
      <Field label="Note (optional)" maxLength={500} value={f.note} onChange={set("note")} />
      <Messages error={act.error} done={null} />
      <div className="pb-row">
        <button type="submit" className="pb-button" disabled={act.busy}>
          {save}
        </button>
        {children}
      </div>
    </form>
  );
}

function ReceiptPick({ entry, reload }: { entry: Entry; reload: () => Promise<void> }) {
  const ws = useWs();
  const act = useAction();
  return (
    <>
      <span className="d-drop" style={{ padding: 0, border: 0 }}>
        <label className="pb-button pb-button--quiet">
          {act.busy ? "Uploading…" : entry.receipt ? "Replace receipt" : "Add receipt"}
          <span className="pb-sr"> for {entry.what}</span>
          <input
            type="file"
            accept="image/*,application/pdf,.heic"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file)
                void act.run(async () => {
                  await upload(
                    `/api/orgs/${ws.slug}/receipts?${new URLSearchParams({ name: file.name, id: entry.id })}`,
                    await shrinkPhoto(file),
                  );
                  await reload();
                });
            }}
          />
        </label>
      </span>
      <Messages error={act.error} done={null} />
    </>
  );
}

function Row({ data, e, reload }: { data: Expenses; e: Entry; reload: () => Promise<void> }) {
  const ws = useWs();
  const act = useAction();
  const [open, setOpen] = useState(false);
  const types = e.kind === "expense" ? data.categories : data.incomeTypes;
  return (
    <li>
      <div className="pb-row" style={{ justifyContent: "space-between" }}>
        <div style={{ flex: "1 1 220px", minWidth: 0 }}>
          <strong>{e.what}</strong>
          <p className="pb-muted" style={{ margin: 0 }}>
            {e.on && formatDay(e.on)} · {types[e.category] ?? "Other"}
            {e.kind === "expense" && (e.receipt ? " · receipt saved" : " · needs a receipt")}
          </p>
        </div>
        <strong>
          {e.kind === "income" ? "+" : ""}
          {formatMoney(e.amountCents ?? 0)}
        </strong>
        <button
          type="button"
          className="pb-button pb-button--quiet"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "Close" : "Open"}
          <span className="pb-sr"> {e.what}</span>
        </button>
      </div>
      {open && (
        <div className="pb-stack" style={{ marginTop: 12 }}>
          <EntryForm
            data={data}
            entry={e}
            kind={e.kind}
            save="Save changes"
            onDone={async () => {
              await reload();
              setOpen(false);
            }}
          />
          <Messages error={act.error} done={null} />
          <div className="pb-row">
            {e.receipt && (
              <button
                type="button"
                className="pb-button pb-button--quiet"
                disabled={act.busy}
                onClick={() => void act.run(() => openReceipt(ws.slug, e.id))}
              >
                See the receipt
              </button>
            )}
            {e.kind === "expense" && <ReceiptPick entry={e} reload={reload} />}
            <button
              type="button"
              className="pb-button pb-button--danger"
              disabled={act.busy}
              onClick={() =>
                window.confirm(
                  `Remove "${e.what}"${e.receipt ? " and its receipt" : ""}? This can't be undone.`,
                ) &&
                void act.run(async () => {
                  await api(`/api/orgs/${ws.slug}/expenses/${e.id}`, { method: "DELETE" });
                  await reload();
                })
              }
            >
              Remove
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

/** Receipts in, details checked, everything listed. */
export function ExpensesCard({ x, changed }: { x: Loaded; changed: () => void }) {
  const ws = useWs();
  const act = useAction();
  const [add, setAdd] = useState<Entry["kind"] | null>(null);
  const [all, setAll] = useState(false);
  const d = x.data;
  const reload = async () => {
    await x.reload();
    changed();
  };
  const waiting = Boolean(d?.drafts.some((e) => e.reading === "waiting"));
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => void x.reload(), 3000);
    return () => clearInterval(t);
  }, [waiting, x.reload]);
  if (x.error) return <Alert kind="error">{x.error.message}</Alert>;
  if (!d) return <p role="status">Loading…</p>;

  const send = (files: File[]) =>
    void act.run(async () => {
      const bad: string[] = [];
      for (const f of files) {
        try {
          await upload(
            `/api/orgs/${ws.slug}/receipts?${new URLSearchParams({ name: f.name })}`,
            await shrinkPhoto(f),
          );
        } catch (e) {
          bad.push(`${f.name}: ${e instanceof Error ? e.message : "didn't upload."}`);
        }
      }
      await reload();
      if (bad.length) throw new ApiFailure(0, "error", bad.join(" "));
      return files.length === 1
        ? "Receipt saved. Check its details below."
        : `${files.length} receipts saved. Check their details below.`;
    });
  const draft = d.drafts.find((e) => e.reading !== "waiting");
  const shown = all ? d.entries : d.entries.slice(0, 8);
  return (
    <section className="pb-card pb-stack" aria-labelledby="exp-h" id="expenses">
      <h2 id="exp-h" style={{ margin: 0 }}>
        Expenses and receipts
      </h2>
      <FilePick
        label="Choose receipts"
        hint="Or drop them here. Photos, screenshots and PDFs, several at once. On a phone you can take a picture."
        accept="image/*,application/pdf,.heic"
        multiple
        busy={act.busy}
        onFiles={send}
      />
      <Messages error={act.error} done={act.done} />
      {waiting && (
        <p role="status" style={{ margin: 0 }}>
          Reading your receipts…
        </p>
      )}
      {draft && (
        <div className="pb-card pb-card--cream pb-stack">
          <div className="pb-row" style={{ justifyContent: "space-between" }}>
            <h3 style={{ margin: 0 }}>
              {draft.reading === "read" ? "Is this right?" : "Add the details"}
            </h3>
            <span className="pb-muted">
              {d.drafts.length === 1 ? "1 receipt" : `${d.drafts.length} receipts`} to check
            </span>
          </div>
          <p style={{ margin: 0 }}>
            {draft.receipt}{" "}
            <button
              type="button"
              className="pb-textbutton"
              onClick={() => void act.run(() => openReceipt(ws.slug, draft.id))}
            >
              See the receipt
            </button>
          </p>
          <EntryForm
            key={draft.id}
            data={d}
            entry={draft}
            kind="expense"
            save="Yes, save it"
            onDone={reload}
          >
            <button
              type="button"
              className="pb-button pb-button--quiet"
              onClick={() =>
                window.confirm("Throw this receipt away? This can't be undone.") &&
                void act.run(async () => {
                  await api(`/api/orgs/${ws.slug}/expenses/${draft.id}`, { method: "DELETE" });
                  await reload();
                })
              }
            >
              Throw it away
            </button>
          </EntryForm>
        </div>
      )}
      {add ? (
        <div className="pb-card pb-card--cream pb-stack">
          <h3 style={{ margin: 0 }}>
            {add === "expense" ? "Add an expense" : "Add money received somewhere else"}
          </h3>
          {add === "income" && (
            <p className="pb-muted" style={{ margin: 0 }}>
              For cash, checks and other apps. Invoices
              {ws.info.org.type === "nonprofit" ? " and donations" : ""} paid here are already
              counted.
            </p>
          )}
          <EntryForm
            key={add}
            data={d}
            kind={add}
            save="Save"
            onDone={async () => {
              await reload();
              setAdd(null);
            }}
          >
            <button
              type="button"
              className="pb-button pb-button--quiet"
              onClick={() => setAdd(null)}
            >
              Never mind
            </button>
          </EntryForm>
        </div>
      ) : (
        <div className="pb-row">
          <button
            type="button"
            className="pb-button pb-button--quiet"
            onClick={() => setAdd("expense")}
          >
            Type one in
          </button>
          <button
            type="button"
            className="pb-button pb-button--quiet"
            onClick={() => setAdd("income")}
          >
            Add money received somewhere else
          </button>
        </div>
      )}
      {d.entries.length > 0 ? (
        <ul className="pb-list" aria-label={`Saved in ${d.year}`}>
          {shown.map((e) => (
            <Row key={e.id} data={d} e={e} reload={reload} />
          ))}
        </ul>
      ) : (
        <p className="pb-muted" style={{ margin: 0 }}>
          Nothing saved for {d.year} yet.
        </p>
      )}
      {d.entries.length > 8 && (
        <div>
          <button type="button" className="pb-button pb-button--quiet" onClick={() => setAll(!all)}>
            {all ? "Show fewer" : `Show all ${d.entries.length}`}
          </button>
        </div>
      )}
    </section>
  );
}
