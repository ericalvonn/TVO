"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { call } from "./portal";
import { money, type MyMoney } from "./money";

/** On the portal home: a pointer to invoices and gifts, when there are any. */
export function MyMoneySummary({ slug }: { slug: string }) {
  const [m, setM] = useState<MyMoney | null>(null);
  useEffect(() => {
    call<MyMoney>(`/api/portal/${slug}/money`).then(setM, () => setM(null));
  }, [slug]);
  if (!m || (m.invoices.length === 0 && m.gifts.length === 0)) return null;
  const due = m.invoices.filter((i) => i.status === "sent" && i.kind !== "estimate");
  const owed = due.reduce((t, i) => t + i.totalCents - i.amountPaidCents, 0);
  return (
    <section aria-labelledby="h-money" className="pb-card pb-stack" style={{ marginTop: 24 }}>
      <h2 id="h-money" style={{ margin: 0 }}>
        {m.invoices.length ? "Invoices and receipts" : "Your gifts"}
      </h2>
      {due.length > 0 && (
        <p style={{ margin: 0 }}>
          {due.length === 1 ? "1 invoice is" : `${due.length} invoices are`} due, {money(owed)} in
          all.
        </p>
      )}
      <p style={{ margin: 0 }}>
        <Link className="pb-button pb-button--quiet" href={`/${slug}/money`}>
          {m.invoices.length ? "See invoices, receipts and gifts" : "See your gifts and receipts"}
        </Link>
      </p>
    </section>
  );
}
