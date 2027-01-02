"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { Alert, Field, Messages, formatDate, useAction, useApi } from "./ui";

interface Domain {
  hostname: string;
  status: "pending" | "verified" | "live";
  problem: "no_record" | "wrong_record" | "dns_unavailable" | "portal_unreachable" | null;
  lastCheckedAt: string | null;
  cnameTarget: string | null;
  railwayVerify: string | null;
  proof: { name: string; value: string };
}
interface View {
  allowed: boolean;
  used: number;
  limit: number;
  domain: Domain | null;
}

const STATUS = {
  pending: { label: "Waiting for DNS", cls: "pb-badge" },
  verified: { label: "Verified, not reachable yet", cls: "pb-badge pb-badge--warn" },
  live: { label: "Live", cls: "pb-badge pb-badge--shared" },
};
const PROBLEM = {
  no_record: "We didn't find the proof record. New records can take an hour or more to show.",
  wrong_record: "There's a proof record, but its value doesn't match. Copy it again from the list.",
  dns_unavailable: "We couldn't ask DNS just now. We'll try again by ourselves.",
  portal_unreachable:
    "The proof record is right, but the address doesn't open the portal yet. Check the other two records, and that Railway shows the address as ready.",
};

/** Setting up a client's own address for its portal, such as portal.example.org. */
export function StudioPortalDomain({ slug }: { slug: string }) {
  const path = `/api/studio/orgs/${slug}/portal-domain`;
  const r = useApi<View>(path);
  const act = useAction();
  const [host, setHost] = useState("");
  const [cname, setCname] = useState<string | null>(null);
  const [verify, setVerify] = useState<string | null>(null);
  const v = r.data;
  const d = v?.domain;
  const records = d
    ? [
        { type: "TXT", name: d.proof.name, value: d.proof.value },
        ...(d.cnameTarget ? [{ type: "CNAME", name: d.hostname, value: d.cnameTarget }] : []),
        ...(d.railwayVerify
          ? [{ type: "TXT", name: `_railway-verify.${d.hostname}`, value: d.railwayVerify }]
          : []),
      ]
    : [];
  const run = (fn: () => Promise<unknown>, done: string) =>
    void act.run(async () => {
      await fn();
      await r.reload();
    }, done);

  return (
    <section
      className="pb-card pb-stack"
      aria-labelledby="portal-domain-h"
      style={{ marginTop: 32 }}
    >
      <h2 id="portal-domain-h" style={{ margin: 0 }}>
        Portal address
      </h2>
      <p className="pb-muted" style={{ margin: 0 }}>
        Their portal can open at their own address, such as portal.example.org. People still sign in
        the same way, and see only what they could before.
      </p>
      {r.error && <Alert kind="error">{r.error.message}</Alert>}
      <Messages error={act.error} done={act.done} />
      {v && !v.allowed && (
        <p style={{ margin: 0 }}>
          {d ? "Their plan has no portal now, so the address is off. " : ""}Portals start with the
          Foundation plan.
        </p>
      )}
      {v && v.allowed && !d && (
        <form
          className="pb-stack"
          onSubmit={(e) => {
            e.preventDefault();
            run(
              () => api(path, { body: { hostname: host } }),
              "Added. Follow the steps below to finish.",
            );
          }}
        >
          <Field
            label="Address"
            hint="A word before their domain, like portal.example.org"
            value={host}
            onChange={(e) => setHost(e.target.value)}
            required
          />
          {v.used >= v.limit - 3 && (
            <p style={{ margin: 0 }}>
              {v.used} of Railway&apos;s {v.limit} addresses are used.
            </p>
          )}
          <div>
            <button type="submit" className="pb-button" disabled={act.busy}>
              Add the address
            </button>
          </div>
        </form>
      )}
      {d && (
        <>
          <p className="pb-row" style={{ margin: 0 }}>
            <strong>{d.hostname}</strong>
            <span className={STATUS[d.status].cls}>{STATUS[d.status].label}</span>
            {d.lastCheckedAt && (
              <span className="pb-muted">Checked {formatDate(d.lastCheckedAt)}</span>
            )}
          </p>
          {d.problem && <Alert kind="info">{PROBLEM[d.problem]}</Alert>}
          {d.status === "live" && (
            <p style={{ margin: 0 }}>
              Links in this client&apos;s emails now use their address. Our own portal address keeps
              working too.
            </p>
          )}
          <h3 style={{ margin: "16px 0 0" }}>1. Add it in Railway</h3>
          <p style={{ margin: 0 }}>
            In the portal service, open Settings, Networking, Custom Domain, and add {d.hostname}.
            Copy the two values Railway shows into these boxes.
          </p>
          <form
            className="pb-stack"
            onSubmit={(e) => {
              e.preventDefault();
              run(
                () =>
                  api(path, {
                    method: "PATCH",
                    body: {
                      cnameTarget: cname ?? d.cnameTarget ?? "",
                      railwayVerify: verify ?? d.railwayVerify ?? "",
                    },
                  }),
                "Saved.",
              );
            }}
          >
            <Field
              label="CNAME value"
              hint="Ends in .up.railway.app"
              value={cname ?? d.cnameTarget ?? ""}
              onChange={(e) => setCname(e.target.value)}
            />
            <Field
              label="TXT value"
              hint="Starts with railway-verify="
              value={verify ?? d.railwayVerify ?? ""}
              onChange={(e) => setVerify(e.target.value)}
            />
            <div>
              <button type="submit" className="pb-button pb-button--quiet" disabled={act.busy}>
                Save Railway&apos;s values
              </button>
            </div>
          </form>
          <h3 style={{ margin: "16px 0 0" }}>2. Send these DNS records to the client</h3>
          <table className="pb-table pb-table--stack">
            <thead>
              <tr>
                <th scope="col">Type</th>
                <th scope="col">Name</th>
                <th scope="col">Value</th>
              </tr>
            </thead>
            <tbody>
              {records.map((x) => (
                <tr key={x.name + x.type}>
                  <td data-label="Type">{x.type}</td>
                  <td data-label="Name" style={{ overflowWrap: "anywhere" }}>
                    {x.name}
                  </td>
                  <td data-label="Value" style={{ overflowWrap: "anywhere" }}>
                    {x.value}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {records.length < 3 && (
            <p style={{ margin: 0 }}>
              Save Railway&apos;s two values first, so the list is complete.
            </p>
          )}
          <p className="pb-muted" style={{ margin: 0 }}>
            They keep all of these for as long as they use the address. We turn it off if the first
            one goes away.
          </p>
          <h3 style={{ margin: "16px 0 0" }}>3. Check it</h3>
          <div className="pb-row">
            <button
              type="button"
              className="pb-button"
              disabled={act.busy}
              onClick={() => run(() => api(`${path}/check`, { body: {} }), "Checked.")}
            >
              Check now
            </button>
            <button
              type="button"
              className="pb-button pb-button--quiet"
              disabled={act.busy}
              onClick={() =>
                window.confirm(
                  `Remove ${d.hostname}? Links already emailed with it will stop working. Take it out of Railway too.`,
                ) && run(() => api(path, { method: "DELETE" }), "Removed.")
              }
            >
              Remove the address
            </button>
          </div>
          <p className="pb-muted" style={{ margin: 0 }}>
            We also check by ourselves, every few minutes at first and then every hour.
          </p>
        </>
      )}
    </section>
  );
}
