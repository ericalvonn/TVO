"use client";

import Link from "next/link";
import { useState } from "react";
import type { ContactRow } from "@/lib/types";
import { ContactPicker } from "./ContactPicker";
import { ContactMessages } from "./Messaging";
import { Alert } from "./ui";
import { useWs } from "./Workspace";

/** Email or text one person, with the conversation so far. */
export function WriteToOne({ channel }: { channel: "email" | "sms" }) {
  const ws = useWs();
  const [who, setWho] = useState<ContactRow | null>(null);
  if (!ws.info.entitlements.modules.includes("messaging"))
    return (
      <Alert kind="info">
        Messages to one person aren&apos;t part of your plan yet.{" "}
        <Link href={`${ws.base}/orders`}>See how to add them</Link>
      </Alert>
    );
  return (
    <section
      className="pb-card pb-stack"
      aria-label={channel === "sms" ? "Text one person" : "Email one person"}
    >
      <h2 style={{ margin: 0 }}>{channel === "sms" ? "Text one person" : "Email one person"}</h2>
      <ContactPicker
        label="Who"
        value={who}
        onChange={setWho}
        minorNote="write to their guardian"
      />
      {who && <ContactMessages key={who.id} contactId={who.id} prefer={channel} />}
    </section>
  );
}
