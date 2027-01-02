"use client";

import { use } from "react";
import { CalendarPage } from "@/components/Calendar";
import { WorkspacePage } from "@/components/Workspace";

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <CalendarPage />
    </WorkspacePage>
  );
}
