"use client";

import { LegalFooter } from "@/components/LegalFooter";
import { useState, type FormEvent } from "react";
import { Alert, Field } from "@/components/ui";
import { api, ApiFailure } from "@/lib/api";

export default function SignIn() {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      setError("Enter your email address, like name@example.com.");
      return;
    }
    setError(null);
    setState("sending");
    try {
      await api("/api/auth/sign-in/magic-link", { body: { email, callbackURL: "/" } });
      setState("sent");
    } catch (err) {
      setError(
        err instanceof ApiFailure && err.status === 429
          ? "Too many sign-in requests. Please wait a minute and try again."
          : "We couldn't send your link. Please try again.",
      );
      setState("idle");
    }
  }

  return (
    <>
      <main id="main" className="pb-container" style={{ maxWidth: 440, paddingTop: 72 }}>
        <p className="d-brand">
          Proof<span>&amp;</span>Batter
        </p>
        <h1>Sign in</h1>
        {state === "sent" ? (
          <Alert kind="success">
            <strong>Check your email.</strong> If {email} has an account, a sign-in link is on its
            way. It works once and expires in 15 minutes.
          </Alert>
        ) : (
          <form onSubmit={submit} className="pb-stack" noValidate>
            <p className="pb-muted">We&apos;ll email you a one-time link. No password needed.</p>
            {error && <Alert kind="error">{error}</Alert>}
            <Field
              label="Email address"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <button
              className="pb-button pb-button--accent"
              type="submit"
              disabled={state === "sending"}
            >
              {state === "sending" ? "Sending…" : "Email me a sign-in link"}
            </button>
          </form>
        )}
      </main>
      <LegalFooter />
    </>
  );
}
