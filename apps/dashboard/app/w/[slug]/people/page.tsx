"use client";

import { use } from "react";
import { MembersPanel } from "@/components/MembersPanel";
import { Shell } from "@/components/Shell";
import { Alert } from "@/components/ui";
import { WorkspaceHeader } from "@/components/WorkspaceNav";
import { SessionGate, useSession } from "@/lib/session";
import { useOrg } from "@/lib/useOrg";

const ASSIGNABLE: Record<string, string[]> = {
  owner: ["owner", "manager", "staff", "volunteer", "member"],
  manager: ["staff", "volunteer", "member"],
};

function People({ slug }: { slug: string }) {
  const { me } = useSession();
  const { info, error } = useOrg(slug);
  const assignable = me.user.isStudioAdmin
    ? ASSIGNABLE.owner!
    : (ASSIGNABLE[info?.myRole ?? ""] ?? []);
  return (
    <Shell current={slug}>
      {error && <Alert kind="error">{error}</Alert>}
      {info && (
        <>
          <WorkspaceHeader info={info} isStudioAdmin={me.user.isStudioAdmin} />
          {assignable.length ? (
            <MembersPanel slug={slug} assignable={assignable} headingLevel={1} />
          ) : (
            <>
              <h1>People</h1>
              <Alert kind="info">Only owners and managers can manage people.</Alert>
            </>
          )}
        </>
      )}
    </Shell>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <SessionGate>
      <People slug={slug} />
    </SessionGate>
  );
}
