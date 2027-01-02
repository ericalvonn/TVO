"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { Me } from "@/lib/api";
import { SessionGate, useSession } from "@/lib/session";
import { useOrg, type OrgInfo } from "@/lib/useOrg";
import { Shell } from "./Shell";
import { Alert } from "./ui";
import { canManage } from "./WorkspaceNav";

export interface Ws {
  slug: string;
  base: string;
  info: OrgInfo;
  me: Me;
  manage: boolean;
  role: string | null;
  labels: { contact: string; contacts: string; item: string; items: string };
}

const WsContext = createContext<Ws | null>(null);

export function useWs() {
  const ws = useContext(WsContext);
  if (!ws) throw new Error("useWs must be inside WorkspacePage");
  return ws;
}

function Frame({ slug, children }: { slug: string; children: ReactNode }) {
  const { me } = useSession();
  const { info, error } = useOrg(slug);
  const l = info?.org.labels ?? {};
  return (
    <Shell current={slug} org={info}>
      {error && <Alert kind="error">{error}</Alert>}
      {info && (
        <WsContext.Provider
          value={{
            slug,
            base: `/w/${slug}`,
            info,
            me,
            manage: canManage(info, me.user.isStudioAdmin),
            role: info.myRole,
            labels: {
              contact: l.contact ?? "Contact",
              contacts: l.contacts ?? "Contacts",
              item: l.item ?? "Case",
              items: l.items ?? "Cases",
            },
          }}
        >
          {!info.myRole && me.user.isStudioAdmin && (
            <div style={{ marginBottom: 20 }}>
              <Alert kind="info">
                You&apos;re viewing {info.org.name} as Proof &amp; Batter studio staff
                {info.supportSessionId
                  ? " with support access. Your actions are logged."
                  : ". Open support access from the studio to see their records."}
              </Alert>
            </div>
          )}
          {children}
        </WsContext.Provider>
      )}
    </Shell>
  );
}

/** A signed-in workspace page: the frame, its menu and the org's labels. */
export function WorkspacePage({ slug, children }: { slug: string; children: ReactNode }) {
  return (
    <SessionGate>
      <Frame slug={slug}>{children}</Frame>
    </SessionGate>
  );
}
