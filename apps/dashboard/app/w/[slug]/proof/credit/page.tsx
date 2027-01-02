"use client";

import { use, useEffect, useState, type FormEvent } from "react";
import { ProofFrame, useProof } from "@/components/Proof";
import { WorkspacePage, useWs } from "@/components/Workspace";
import {
  Alert,
  Checkbox,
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
import type { Credit, CreditProfile, Tradeline } from "@/lib/proof";

const BUREAUS = {
  dnb: "Dun & Bradstreet",
  experian: "Experian Business",
  equifax: "Equifax Business",
} as const;
const FILE_STATUS = { unknown: "Not checked yet", none: "No file yet", open: "File open" };
const LINE_KINDS: Record<string, string> = {
  net_terms: "Net terms with a supplier",
  store_card: "Store card",
  fleet: "Fuel or fleet card",
  business_card: "Business credit card",
  loan: "Loan",
  lease: "Lease",
  other: "Something else",
};

const num = (s: string) => (s.trim() === "" ? null : Number(s));
const str = (n: number | null) => (n === null ? "" : String(n));

function ProfileForm({ p, onData }: { p: CreditProfile; onData: (c: Credit) => void }) {
  const ws = useWs();
  const act = useAction();
  const init = () => ({
    dunsNumber: p.dunsNumber ?? "",
    dunsStatus: p.dunsStatus,
    dnbFile: p.dnbFile,
    experianFile: p.experianFile,
    equifaxFile: p.equifaxFile,
    paydex: str(p.paydex),
    paydexOn: p.paydexOn ?? "",
    intelliscore: str(p.intelliscore),
    intelliscoreOn: p.intelliscoreOn ?? "",
    equifaxScore: str(p.equifaxScore),
    equifaxScoreOn: p.equifaxScoreOn ?? "",
    lastReviewedOn: p.lastReviewedOn ?? "",
    nextReviewOn: p.nextReviewOn ?? "",
    notes: p.notes,
  });
  const [f, setF] = useState(init);
  useEffect(() => setF(init()), [p.updatedAt]);
  const set = (k: keyof ReturnType<typeof init>) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      onData(
        await api<Credit>(`/api/ws/${ws.slug}/proof/credit`, {
          method: "PUT",
          body: {
            ...f,
            dunsNumber: f.dunsNumber.replace(/[\s-]/g, "") || null,
            paydex: num(f.paydex),
            intelliscore: num(f.intelliscore),
            equifaxScore: num(f.equifaxScore),
            paydexOn: f.paydexOn || null,
            intelliscoreOn: f.intelliscoreOn || null,
            equifaxScoreOn: f.equifaxScoreOn || null,
            lastReviewedOn: f.lastReviewedOn || null,
            nextReviewOn: f.nextReviewOn || null,
          },
        }),
      );
    }, "Saved.");
  };
  const fileSelect = (k: "dnbFile" | "experianFile" | "equifaxFile", label: string) => (
    <Select label={label} value={f[k]} onChange={(e) => set(k)(e.target.value)}>
      {Object.entries(FILE_STATUS).map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </Select>
  );
  return (
    <form className="pb-card pb-stack" onSubmit={submit} noValidate aria-labelledby="h-profile">
      <h2 id="h-profile" style={{ marginTop: 0 }}>
        Your business credit file
      </h2>
      <p className="pb-muted" style={{ margin: 0 }}>
        Type in what the bureaus show you. We never pull your credit. Business credit only; keep
        personal credit out of here.
      </p>
      <div className="pb-grid">
        <Select
          label="D-U-N-S number"
          value={f.dunsStatus}
          onChange={(e) => set("dunsStatus")(e.target.value)}
        >
          <option value="none">Not requested yet</option>
          <option value="applied">Requested, waiting</option>
          <option value="assigned">We have one</option>
        </Select>
        <Field
          label="The 9-digit number"
          inputMode="numeric"
          autoComplete="off"
          value={f.dunsNumber}
          onChange={(e) => set("dunsNumber")(e.target.value)}
        />
      </div>
      <div className="pb-grid">
        {fileSelect("dnbFile", "Dun & Bradstreet file")}
        {fileSelect("experianFile", "Experian Business file")}
        {fileSelect("equifaxFile", "Equifax Business file")}
      </div>
      <div className="pb-grid">
        <Field
          label="PAYDEX (0 to 100)"
          inputMode="numeric"
          value={f.paydex}
          onChange={(e) => set("paydex")(e.target.value)}
        />
        <Field
          label="PAYDEX as of"
          type="date"
          value={f.paydexOn}
          onChange={(e) => set("paydexOn")(e.target.value)}
        />
      </div>
      <div className="pb-grid">
        <Field
          label="Intelliscore (0 to 100)"
          inputMode="numeric"
          value={f.intelliscore}
          onChange={(e) => set("intelliscore")(e.target.value)}
        />
        <Field
          label="Intelliscore as of"
          type="date"
          value={f.intelliscoreOn}
          onChange={(e) => set("intelliscoreOn")(e.target.value)}
        />
      </div>
      <div className="pb-grid">
        <Field
          label="Equifax business score (101 to 992)"
          inputMode="numeric"
          value={f.equifaxScore}
          onChange={(e) => set("equifaxScore")(e.target.value)}
        />
        <Field
          label="Equifax score as of"
          type="date"
          value={f.equifaxScoreOn}
          onChange={(e) => set("equifaxScoreOn")(e.target.value)}
        />
      </div>
      <div className="pb-grid">
        <Field
          label="Last reviewed"
          type="date"
          value={f.lastReviewedOn}
          onChange={(e) => set("lastReviewedOn")(e.target.value)}
        />
        <Field
          label="Next review"
          type="date"
          value={f.nextReviewOn}
          onChange={(e) => set("nextReviewOn")(e.target.value)}
        />
      </div>
      <TextArea
        label="Notes"
        rows={3}
        hint="No card or account numbers."
        value={f.notes}
        onChange={(e) => set("notes")(e.target.value)}
      />
      <Messages error={act.error} done={act.done} />
      <div>
        <button type="submit" className="pb-button pb-button--accent" disabled={act.busy}>
          Save the credit file
        </button>
      </div>
    </form>
  );
}

function TradelineForm({
  t,
  onData,
  onDone,
}: {
  t?: Tradeline;
  onData: (c: Credit) => void;
  onDone: () => void;
}) {
  const ws = useWs();
  const act = useAction();
  const [f, setF] = useState({
    vendor: t?.vendor ?? "",
    kind: t?.kind ?? "net_terms",
    reportsTo: t?.reportsTo ?? [],
    terms: t?.terms ?? "Net 30",
    creditLimit:
      t?.creditLimitCents === null || t?.creditLimitCents === undefined
        ? ""
        : String(t.creditLimitCents / 100),
    openedOn: t?.openedOn ?? "",
    status: t?.status ?? "open",
    paymentsOnTime: String(t?.paymentsOnTime ?? 0),
    paymentsLate: String(t?.paymentsLate ?? 0),
    lastReportedOn: t?.lastReportedOn ?? "",
    notes: t?.notes ?? "",
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      const limit = num(f.creditLimit.replace(/[$,]/g, ""));
      const body = {
        vendor: f.vendor,
        kind: f.kind,
        reportsTo: f.reportsTo,
        terms: f.terms,
        creditLimitCents: limit === null ? null : Math.round(limit * 100),
        openedOn: f.openedOn || null,
        status: f.status,
        paymentsOnTime: Number(f.paymentsOnTime || 0),
        paymentsLate: Number(f.paymentsLate || 0),
        lastReportedOn: f.lastReportedOn || null,
        notes: f.notes,
      };
      const path = `/api/ws/${ws.slug}/proof/credit/tradelines${t ? `/${t.id}` : ""}`;
      onData(await api<Credit>(path, { method: t ? "PATCH" : "POST", body }));
      onDone();
    });
  };
  return (
    <form className="pb-stack" onSubmit={submit} noValidate>
      <Field
        label="Supplier"
        required
        value={f.vendor}
        onChange={(e) => setF({ ...f, vendor: e.target.value })}
      />
      <div className="pb-grid">
        <Select
          label="Kind of account"
          value={f.kind}
          onChange={(e) => setF({ ...f, kind: e.target.value })}
        >
          {Object.entries(LINE_KINDS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
        <Field
          label="Terms"
          value={f.terms}
          onChange={(e) => setF({ ...f, terms: e.target.value })}
        />
        <Select
          label="Status"
          value={f.status}
          onChange={(e) => setF({ ...f, status: e.target.value as Tradeline["status"] })}
        >
          <option value="applied">Applied</option>
          <option value="open">Open</option>
          <option value="closed">Closed</option>
        </Select>
      </div>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend style={{ fontWeight: 700, marginBottom: 4 }}>Reports to</legend>
        {(Object.keys(BUREAUS) as (keyof typeof BUREAUS)[]).map((b) => (
          <Checkbox
            key={b}
            label={BUREAUS[b]}
            checked={f.reportsTo.includes(b)}
            onChange={(e) =>
              setF({
                ...f,
                reportsTo: e.target.checked
                  ? [...f.reportsTo, b]
                  : f.reportsTo.filter((x) => x !== b),
              })
            }
          />
        ))}
      </fieldset>
      <div className="pb-grid">
        <Field
          label="Credit limit, if any"
          inputMode="decimal"
          value={f.creditLimit}
          onChange={(e) => setF({ ...f, creditLimit: e.target.value })}
        />
        <Field
          label="Opened"
          type="date"
          value={f.openedOn}
          onChange={(e) => setF({ ...f, openedOn: e.target.value })}
        />
        <Field
          label="Last reported"
          type="date"
          value={f.lastReportedOn}
          onChange={(e) => setF({ ...f, lastReportedOn: e.target.value })}
        />
      </div>
      <div className="pb-grid">
        <Field
          label="Payments on time"
          inputMode="numeric"
          value={f.paymentsOnTime}
          onChange={(e) => setF({ ...f, paymentsOnTime: e.target.value.replace(/\D/g, "") })}
        />
        <Field
          label="Payments late"
          inputMode="numeric"
          value={f.paymentsLate}
          onChange={(e) => setF({ ...f, paymentsLate: e.target.value.replace(/\D/g, "") })}
        />
      </div>
      <TextArea
        label="Notes"
        rows={2}
        hint="No account numbers."
        value={f.notes}
        onChange={(e) => setF({ ...f, notes: e.target.value })}
      />
      <Messages error={act.error} done={null} />
      <div className="pb-row">
        <button type="submit" className="pb-button pb-button--accent" disabled={act.busy}>
          {t ? "Save the account" : "Add the account"}
        </button>
        <button type="button" className="pb-button pb-button--quiet" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function CreditPage() {
  const ws = useWs();
  const { data: o, error, allowed } = useProof();
  const r = useApi<Credit>(o?.modules.credit ? `/api/ws/${ws.slug}/proof/credit` : null);
  const act = useAction();
  const [editing, setEditing] = useState<string | null>(null);
  const c = r.data;
  const pct = c
    ? Math.min(
        100,
        Math.round(
          (Math.min(c.progress.dnbTradelines, c.progress.goalTradelines) /
            c.progress.goalTradelines) *
            100,
        ),
      )
    : 0;
  return (
    <ProofFrame overview={o} error={error} allowed={allowed}>
      <h1>Business credit</h1>
      <p className="pb-muted" style={{ maxWidth: 680 }}>
        Dun &amp; Bradstreet starts a business credit file once three accounts from at least two
        suppliers report your payments. Track where you stand and what to do next.
      </p>
      {o && !o.modules.credit && (
        <Alert kind="info">The credit tracker comes with the Growth plan.</Alert>
      )}
      {r.error && <Alert kind="error">{r.error.message}</Alert>}
      {c && (
        <div className="pb-split" style={{ marginTop: 16 }}>
          <div className="pb-stack">
            <section className="pb-card d-teal" aria-labelledby="h-progress">
              <h2 id="h-progress" style={{ marginTop: 0 }}>
                {c.progress.ready
                  ? "You have enough reporting accounts"
                  : "Progress toward a D&B file"}
              </h2>
              <p style={{ margin: "0 0 4px" }}>
                <strong>
                  {c.progress.dnbTradelines} of {c.progress.goalTradelines}
                </strong>{" "}
                accounts reporting to D&amp;B, from{" "}
                <strong>
                  {c.progress.dnbSuppliers} of {c.progress.goalSuppliers}
                </strong>{" "}
                suppliers
              </p>
              <div className="pb-meter" aria-hidden="true">
                <span style={{ width: `${pct}%` }} />
              </div>
              {c.progress.nextSteps.length > 0 && (
                <>
                  <h3>Next steps</h3>
                  <ol>
                    {c.progress.nextSteps.map((s) => (
                      <li key={s}>{s}</li>
                    ))}
                  </ol>
                </>
              )}
            </section>
            <section aria-labelledby="h-lines">
              <h2 id="h-lines">Accounts that build credit</h2>
              {c.tradelines.length ? (
                <ul className="pb-list pb-stack">
                  {c.tradelines.map((t) => (
                    <li key={t.id} className="pb-card">
                      {editing === t.id ? (
                        <TradelineForm t={t} onData={r.setData} onDone={() => setEditing(null)} />
                      ) : (
                        <>
                          <p
                            className="pb-row"
                            style={{ justifyContent: "space-between", margin: 0 }}
                          >
                            <strong>{t.vendor}</strong>
                            <span
                              className={
                                t.status === "open" ? "pb-badge pb-badge--shared" : "pb-badge"
                              }
                            >
                              {t.status === "open"
                                ? "Open"
                                : t.status === "applied"
                                  ? "Applied"
                                  : "Closed"}
                            </span>
                          </p>
                          <p className="pb-muted" style={{ margin: "4px 0" }}>
                            {[
                              LINE_KINDS[t.kind],
                              t.terms,
                              t.creditLimitCents !== null &&
                                `limit ${formatMoney(t.creditLimitCents)}`,
                              t.openedOn && `opened ${formatDay(t.openedOn)}`,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </p>
                          <p style={{ margin: "0 0 4px" }}>
                            {t.reportsTo.length
                              ? `Reports to ${t.reportsTo.map((b) => BUREAUS[b]).join(", ")}`
                              : "Doesn't report to a business bureau"}
                          </p>
                          <p className="pb-muted" style={{ margin: 0 }}>
                            {t.paymentsOnTime} on time · {t.paymentsLate} late
                            {t.lastReportedOn && ` · last reported ${formatDay(t.lastReportedOn)}`}
                          </p>
                          {t.notes && <p style={{ margin: "4px 0 0" }}>{t.notes}</p>}
                          {c.canEdit && (
                            <div className="pb-row" style={{ marginTop: 8 }}>
                              <button
                                type="button"
                                className="pb-link-button"
                                onClick={() => setEditing(t.id)}
                              >
                                Change {t.vendor}
                              </button>
                              <button
                                type="button"
                                className="pb-link-button"
                                disabled={act.busy}
                                onClick={() =>
                                  window.confirm(`Remove ${t.vendor} from the tracker?`) &&
                                  void act.run(async () =>
                                    r.setData(
                                      await api<Credit>(
                                        `/api/ws/${ws.slug}/proof/credit/tradelines/${t.id}`,
                                        { method: "DELETE" },
                                      ),
                                    ),
                                  )
                                }
                              >
                                Remove {t.vendor}
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="pb-muted">No accounts yet.</p>
              )}
              {c.canEdit &&
                (editing === "new" ? (
                  <div className="pb-card" style={{ marginTop: 16 }}>
                    <h3 style={{ marginTop: 0 }}>Add an account</h3>
                    <TradelineForm onData={r.setData} onDone={() => setEditing(null)} />
                  </div>
                ) : (
                  <button
                    type="button"
                    className="pb-button"
                    style={{ marginTop: 16 }}
                    onClick={() => setEditing("new")}
                  >
                    Add an account
                  </button>
                ))}
              <Messages error={act.error} done={null} />
            </section>
          </div>
          <aside>
            {c.canEdit ? (
              <ProfileForm p={c.profile} onData={r.setData} />
            ) : (
              <section className="pb-card" aria-labelledby="h-file">
                <h2 id="h-file" style={{ marginTop: 0 }}>
                  Credit file
                </h2>
                <p>
                  D-U-N-S:{" "}
                  {c.profile.dunsStatus === "assigned"
                    ? "assigned"
                    : c.profile.dunsStatus === "applied"
                      ? "requested"
                      : "not requested yet"}
                </p>
                <p>D&amp;B file: {FILE_STATUS[c.profile.dnbFile].toLowerCase()}</p>
                {c.profile.paydex !== null && <p>PAYDEX: {c.profile.paydex}</p>}
                {c.profile.nextReviewOn && <p>Next review: {formatDay(c.profile.nextReviewOn)}</p>}
              </section>
            )}
          </aside>
        </div>
      )}
    </ProofFrame>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <CreditPage />
    </WorkspacePage>
  );
}
