"use client";

import { useState } from "react";
import { Alert, Toggle, formatMoney, useApi } from "./ui";
import { useWs } from "./Workspace";

type By = "month" | "year";

/** What came in, month by month or year by year. Pick a bar to see its total. */
export function MoneyReceived() {
  const ws = useWs();
  const [by, setBy] = useState<By>("month");
  const [picked, setPicked] = useState<string | null>(null);
  const r = useApi<{ periods: { startsOn: string; cents: number }[] }>(
    `/api/orgs/${ws.slug}/received?by=${by}`,
  );
  const rows = r.data?.periods ?? [];
  const top = Math.max(1, ...rows.map((p) => p.cents));
  const at = rows.find((p) => p.startsOn === picked) ?? rows.at(-1);
  // The day is a calendar day, not an instant: read its own numbers.
  const name = (d: string, long = false) => {
    const [y, m] = d.split("-").map(Number) as [number, number];
    return by === "year"
      ? String(y)
      : new Date(y, m - 1, 1).toLocaleDateString(
          "en-US",
          long ? { month: "long", year: "numeric" } : { month: "short" },
        );
  };
  const whole = (c: number) => formatMoney(c).replace(/\.00$/, "");
  return (
    <section className="pb-card d-wide" aria-labelledby="received-h">
      <div className="pb-row" style={{ justifyContent: "space-between", marginBottom: 16 }}>
        <h2 id="received-h" style={{ margin: 0 }}>
          Money received
        </h2>
        <Toggle<By>
          label="Show money received by"
          value={by}
          options={[
            ["month", "Monthly"],
            ["year", "Yearly"],
          ]}
          onChange={(v) => {
            setBy(v);
            setPicked(null);
          }}
        />
      </div>
      {r.error && <Alert kind="error">{r.error.message}</Alert>}
      {at && (
        <>
          <p aria-live="polite" style={{ margin: "0 0 16px" }}>
            <span className="pb-stat" style={{ marginRight: 10 }}>
              {whole(at.cents)}
            </span>
            <span className="pb-muted">
              in {name(at.startsOn, true)}
              {at === rows.at(-1) ? " so far" : ""}
            </span>
          </p>
          <div className="d-bars">
            {rows.map((p) => (
              <button
                key={p.startsOn}
                type="button"
                aria-pressed={p === at}
                onClick={() => setPicked(p.startsOn)}
              >
                <span style={{ height: `${Math.round((p.cents / top) * 82)}%` }} />
                <span>
                  {name(p.startsOn)}
                  <span className="pb-sr">
                    {by === "month" && ` ${p.startsOn.slice(0, 4)}`}, {whole(p.cents)}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
