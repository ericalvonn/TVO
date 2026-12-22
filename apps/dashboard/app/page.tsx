"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { Shell } from "@/components/Shell";
import { EmptyState } from "@/components/ui";
import { SessionGate, useSession } from "@/lib/session";

function Home() {
  const { me } = useSession();
  const router = useRouter();
  const workspaces = me.memberships.filter((m) => m.role !== "member");
  const only = !me.user.isStudioAdmin && workspaces.length === 1 ? workspaces[0] : null;

  useEffect(() => {
    if (me.user.isStudioAdmin) router.replace("/studio");
    else if (only) router.replace(`/w/${only.slug}`);
  }, [me, only, router]);

  if (me.user.isStudioAdmin || only) return null;
  return (
    <Shell>
      <h1>Choose a workspace</h1>
      {workspaces.length ? (
        <ul className="pb-stack" style={{ listStyle: "none", padding: 0 }}>
          {workspaces.map((w) => (
            <li key={w.slug}>
              <Link className="pb-button pb-button--quiet" href={`/w/${w.slug}`}>
                {w.name}
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState title="You're not part of a workspace yet">
          If you were invited as a member or customer, use the portal link in your invitation email.
        </EmptyState>
      )}
    </Shell>
  );
}

export default function Page() {
  return (
    <SessionGate>
      <Home />
    </SessionGate>
  );
}
