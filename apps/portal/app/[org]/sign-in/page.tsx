"use client";

import { use, useState, type FormEvent } from "react";
import { PasswordField, authCall } from "@/components/Password";
import { BrandedPage } from "@/lib/brand";

export default function SignIn({ params }: { params: Promise<{ org: string }> }) {
  const { org: slug } = use(params);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const valid = /^\S+@\S+\.\S+$/.test(email.trim());
  const signIn = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid || !password) return setError("Enter your email address and your password.");
    setBusy(true);
    const problem = await authCall("sign-in/email", {
      email: email.trim(),
      password,
      rememberMe: remember,
    });
    setError(problem);
    if (problem) setBusy(false);
    else window.location.assign(`/${slug}`);
  };
  const problem = error && (
    <div className="pb-alert pb-alert--error" role="alert">
      {error}
    </div>
  );
  const address = (
    <div className="pb-field">
      <label htmlFor="email">Email address</label>
      <input
        id="email"
        className="pb-input"
        type="email"
        autoComplete="username"
        required
        value={email}
        onChange={(e) => setEmail(e.target.value)}
      />
    </div>
  );
  return (
    <BrandedPage slug={slug} bar={<span className="p-gap" />}>
      {(org) => (
        <main id="main" className="pb-card p-auth">
          <h1>Sign in to your {org.name} portal</h1>
          <form onSubmit={signIn} className="pb-stack" noValidate>
            <p>See your requests, appointments and receipts in one place.</p>
            {problem}
            {address}
            <PasswordField
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <div className="pb-row" style={{ justifyContent: "space-between" }}>
              <label className="pb-check">
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(e) => setRemember(e.target.checked)}
                />
                <span>Remember me</span>
              </label>
            </div>
            <button className="pb-button pb-button--accent" type="submit" disabled={busy}>
              {busy ? "One moment…" : "Sign in"}
            </button>
          </form>
          <p className="pb-muted" style={{ marginTop: 20 }}>
            Accounts are set up by {org.name}. First time here? Use the temporary password from your
            invitation email. Can&apos;t get in? Ask {org.name} for a new one.
          </p>
        </main>
      )}
    </BrandedPage>
  );
}
