"use client";

import { use, useState, type FormEvent } from "react";
import { BrandedPage } from "@/lib/brand";

export default function SignIn({ params }: { params: Promise<{ org: string }> }) {
  const { org: slug } = use(params);
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");

  async function submit(e: FormEvent) {
    e.preventDefault();
    setState("sending");
    const res = await fetch("/api/auth/sign-in/magic-link", {
      method: "POST",
      headers: { "content-type": "application/json" },
      // Absolute, so Better Auth returns people to this portal rather than the dashboard.
      body: JSON.stringify({ email, callbackURL: `${window.location.origin}/${slug}` }),
    }).catch(() => null);
    setState(res?.ok ? "sent" : "error");
  }

  return (
    <BrandedPage slug={slug}>
      {(org) => (
        <main id="main" className="pb-container" style={{ maxWidth: 440, paddingTop: 40 }}>
          <h1>Sign in to your {org.name} portal</h1>
          {state === "sent" ? (
            <div className="pb-alert pb-alert--success" role="status">
              <strong>Check your email.</strong> If {email} is on file with {org.name}, a sign-in
              link is on its way. It works once and expires in 15 minutes.
            </div>
          ) : (
            <form onSubmit={submit} className="pb-stack" noValidate>
              <p>
                See your requests, appointments and receipts in one place. We&apos;ll email you a
                one-time link, no password needed.
              </p>
              {state === "error" && (
                <div className="pb-alert pb-alert--error" role="alert">
                  We couldn&apos;t send your link. Please wait a minute and try again.
                </div>
              )}
              <div className="pb-field">
                <label htmlFor="email">Email address</label>
                <input
                  id="email"
                  className="pb-input"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
              <button
                className="pb-button pb-button--accent"
                type="submit"
                disabled={state === "sending" || !email}
              >
                {state === "sending" ? "Sending…" : "Email me a sign-in link"}
              </button>
            </form>
          )}
        </main>
      )}
    </BrandedPage>
  );
}
