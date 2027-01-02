"use client";

import { use, useEffect, useState, type FormEvent } from "react";
import { PasswordField, authCall } from "@/components/Password";
import { BrandedPage } from "@/lib/brand";

type Step = "sign-in" | "forgot" | "link-sent" | "reset-sent";

export default function SignIn({ params }: { params: Promise<{ org: string }> }) {
  const { org: slug } = use(params);
  const [step, setStep] = useState<Step>("sign-in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has("saved")) setSaved(true);
  }, []);

  const home = () => `${window.location.origin}/${slug}`;
  const valid = /^\S+@\S+\.\S+$/.test(email.trim());
  const go = (s: Step) => {
    setError(null);
    setBusy(false);
    setStep(s);
  };
  async function send(path: string, body: object, then: () => void) {
    setBusy(true);
    setSaved(false);
    const problem = await authCall(path, { email: email.trim(), ...body });
    setError(problem);
    if (problem) setBusy(false);
    else then();
  }
  const needEmail = () => setError("Enter your email address first.");
  const signIn = (e: FormEvent) => {
    e.preventDefault();
    if (!valid || !password) return setError("Enter your email address and your password.");
    void send("sign-in/email", { password, rememberMe: remember }, () =>
      window.location.assign(`/${slug}`),
    );
  };
  // Absolute, so the link returns people to this portal rather than the dashboard.
  const emailLink = () =>
    valid
      ? void send("sign-in/magic-link", { callbackURL: home() }, () => go("link-sent"))
      : needEmail();
  const forgot = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return needEmail();
    void send("request-password-reset", { redirectTo: `${home()}/reset-password` }, () =>
      go("reset-sent"),
    );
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
  const back = (
    <p>
      <button type="button" className="pb-textbutton" onClick={() => go("sign-in")}>
        Back to sign in
      </button>
    </p>
  );

  return (
    <BrandedPage slug={slug}>
      {(org) => (
        <main id="main" className="pb-container" style={{ maxWidth: 440, paddingTop: 40 }}>
          {step === "sign-in" && (
            <>
              <h1>Sign in to your {org.name} portal</h1>
              <form onSubmit={signIn} className="pb-stack" noValidate>
                <p>See your requests, appointments and receipts in one place.</p>
                {saved && (
                  <div className="pb-alert pb-alert--success" role="status">
                    Your new password is saved. Sign in with it.
                  </div>
                )}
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
                  <button type="button" className="pb-textbutton" onClick={() => go("forgot")}>
                    Forgot password?
                  </button>
                </div>
                <button className="pb-button pb-button--accent" type="submit" disabled={busy}>
                  {busy ? "One moment…" : "Sign in"}
                </button>
              </form>
              <p className="pb-muted" style={{ marginTop: 20 }}>
                First time here? Use the temporary password from your invitation email. Or{" "}
                <button type="button" className="pb-textbutton" disabled={busy} onClick={emailLink}>
                  email me a link instead
                </button>
                . Accounts are set up by {org.name}.
              </p>
            </>
          )}
          {step === "forgot" && (
            <>
              <h1>Forgot your password?</h1>
              <form onSubmit={forgot} className="pb-stack" noValidate>
                <p>We&apos;ll email you a link to create a new one.</p>
                {problem}
                {address}
                <button className="pb-button pb-button--accent" type="submit" disabled={busy}>
                  {busy ? "Sending…" : "Email me the link"}
                </button>
              </form>
              {back}
            </>
          )}
          {(step === "link-sent" || step === "reset-sent") && (
            <>
              <h1>Check your email</h1>
              <div className="pb-alert pb-alert--success" role="status">
                If {email} is on file with {org.name}, a link{" "}
                {step === "link-sent" ? "to sign in" : "to create a new password"} is on its way. It
                works once and expires in {step === "link-sent" ? "15 minutes" : "an hour"}.
              </div>
              {back}
            </>
          )}
        </main>
      )}
    </BrandedPage>
  );
}
