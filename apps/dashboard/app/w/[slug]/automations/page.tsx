"use client";

import { use } from "react";
import { RECIPE, type Recipe } from "@/components/Texting";
import { WorkspacePage, useWs } from "@/components/Workspace";
import { Alert, useApi } from "@/components/ui";

function AutomationsPage() {
  const ws = useWs();
  const r = useApi<{ recipes: Recipe[] }>(`/api/ws/${ws.slug}/automations`);
  return (
    <div className="pb-stack">
      <h1>Automations</h1>
      <p className="pb-muted" style={{ margin: 0, maxWidth: 680 }}>
        What goes out for you without anyone lifting a finger. The studio sets these up and changes
        the wording with you; ask in Studio work if you&apos;d like one changed.
      </p>
      {r.error && <Alert kind="error">{r.error.message}</Alert>}
      <ul className="pb-list pb-stack" style={{ padding: 0 }}>
        {r.data?.recipes.map((rc) => (
          <li key={rc.key} className="pb-card pb-stack">
            <div className="pb-row" style={{ justifyContent: "space-between" }}>
              <h2 style={{ margin: 0, fontSize: "1.25rem" }}>{RECIPE[rc.key].name}</h2>
              <span className={`pb-badge${rc.enabled ? "" : " pb-badge--warn"}`}>
                {rc.enabled ? "On" : rc.available ? "Off" : "Not in your plan"}
              </span>
            </div>
            <p style={{ margin: 0 }}>{RECIPE[rc.key].what}</p>
            {rc.enabled && (
              <p className="pb-muted" style={{ margin: 0 }}>
                {rc.settings.delayHours ? `Goes out ${rc.settings.delayHours} hours after. ` : ""}
                {rc.settings.text === false ? "Email only. " : ""}
                Ran {rc.sentLast30Days} {rc.sentLast30Days === 1 ? "time" : "times"} in the last 30
                days.
              </p>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <AutomationsPage />
    </WorkspacePage>
  );
}
