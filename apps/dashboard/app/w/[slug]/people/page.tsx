"use client";

import { use } from "react";
import { MembersPanel } from "@/components/MembersPanel";
import { WorkspacePage, useWs } from "@/components/Workspace";
import { Alert, PageHead } from "@/components/ui";

const ASSIGNABLE: Record<string, string[]> = {
  owner: ["owner", "manager", "staff", "volunteer", "member"],
  manager: ["staff", "volunteer", "member"],
};

function Team() {
  const ws = useWs();
  const assignable = ws.me.user.isStudioAdmin
    ? ASSIGNABLE.owner!
    : (ASSIGNABLE[ws.role ?? ""] ?? []);
  return (
    <>
      <PageHead title="Your team">Who works here, and what each person can do.</PageHead>
      {assignable.length ? (
        <MembersPanel slug={ws.slug} assignable={assignable} heading={null} />
      ) : (
        <Alert kind="info">Only owners and managers can manage people.</Alert>
      )}
    </>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <Team />
    </WorkspacePage>
  );
}
