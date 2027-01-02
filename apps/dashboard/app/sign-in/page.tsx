"use client";

import { useEffect, useState, type FormEvent } from "react";
import { AuthScene } from "@/components/AuthScene";
import { PasswordField, authCall } from "@/components/Password";
import { Alert, Checkbox, Field } from "@/components/ui";

type Step = "sign-in" | "forgot" | "link-sent" | "reset-sent";

export default function SignIn() {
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

  async function send(path: string, body: object, then: () => void) {
    setBusy(true);
    setSaved(false);
    const problem = await authCall(path, body);
    setError(problem);
    if (problem) setBusy(false);
    else then();
  }
  const go = (s: Step) => {
    setError(null);
    setBusy(false);
    setStep(s);
  };
  const valid = /^\S+@\S+\.\S+$/.test(email.trim());
  const needEmail = () => setError("Enter your email address first.");

  const signIn = (e: FormEvent) => {
    e.preventDefault();
    if (!valid || !password) return setError("Enter your email address and your password.");
    void send("sign-in/email", { email: email.trim(), password, rememberMe: remember }, () =>
      window.location.assign("/"),
    );
  };
  const emailLink = () =>
    valid
      ? void send("sign-in/magic-link", { email: email.trim(), callbackURL: "/" }, () =>
          go("link-sent"),
        )
      : needEmail();
  const forgot = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return needEmail();
    void send(
      "request-password-reset",
      { email: email.trim(), redirectTo: `${window.location.origin}/reset-password` },
      () => go("reset-sent"),
    );
  };
  const address = (
    <Field
      label="Email address"
      type="email"
      autoComplete="username"
      placeholder="name@example.com"
      required
      value={email}
      onChange={(e) => setEmail(e.target.value)}
    />
  );
  const back = (
    <button type="button" className="a-text" onClick={() => go("sign-in")}>
      Back to sign in
    </button>
  );

  return (
    <AuthScene>
      {step === "sign-in" && (
        <>
          <h1>
            Welcome back<i>.</i>
          </h1>
          <form onSubmit={signIn} className="pb-stack" noValidate>
            <p className="pb-muted">Sign in to your account</p>
            {saved && <Alert kind="success">Your new password is saved. Sign in with it.</Alert>}
            {error && <Alert kind="error">{error}</Alert>}
            {address}
            <PasswordField
              autoComplete="current-password"
              placeholder="Your password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <div className="pb-row" style={{ justifyContent: "space-between" }}>
              <Checkbox
                label="Remember me"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
              />
              <button type="button" className="a-text" onClick={() => go("forgot")}>
                Forgot password?
              </button>
            </div>
            <button className="pb-button pb-button--accent" type="submit" disabled={busy}>
              {busy ? "One moment…" : "Sign in"}
            </button>
          </form>
          <p className="a-note">
            First time here? Use the temporary password from your invitation email. Or{" "}
            <button type="button" className="a-text" disabled={busy} onClick={emailLink}>
              email me a link instead
            </button>
            .
          </p>
        </>
      )}
      {step === "forgot" && (
        <>
          <h1>
            Forgot your password<i>?</i>
          </h1>
          <form onSubmit={forgot} className="pb-stack" noValidate>
            <p className="pb-muted">We&apos;ll email you a link to create a new one.</p>
            {error && <Alert kind="error">{error}</Alert>}
            {address}
            <button className="pb-button pb-button--accent" type="submit" disabled={busy}>
              {busy ? "Sending…" : "Email me the link"}
            </button>
          </form>
          <p className="a-note">{back}</p>
        </>
      )}
      {(step === "link-sent" || step === "reset-sent") && (
        <>
          <h1>
            Check your email<i>.</i>
          </h1>
          <Alert kind="success">
            If {email} has an account, a link{" "}
            {step === "link-sent" ? "to sign in" : "to create a new password"} is on its way. It
            works once and expires in {step === "link-sent" ? "15 minutes" : "an hour"}.
          </Alert>
          <p className="a-note">{back}</p>
        </>
      )}
    </AuthScene>
  );
}
