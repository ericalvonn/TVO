"use client";

import { useState, type FormEvent } from "react";
import { AuthScene } from "@/components/AuthScene";
import { PasswordField, authCall } from "@/components/Password";
import { Alert, Checkbox, Field } from "@/components/ui";

export default function SignIn() {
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
    else window.location.assign("/");
  };
  return (
    <AuthScene>
      <h1>
        Welcome back<i>.</i>
      </h1>
      <form onSubmit={signIn} className="pb-stack" noValidate>
        <p className="pb-muted">Sign in to your account</p>
        {error && <Alert kind="error">{error}</Alert>}
        <Field
          label="Email address"
          type="email"
          autoComplete="username"
          placeholder="name@example.com"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <PasswordField
          autoComplete="current-password"
          placeholder="Your password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <Checkbox
          label="Remember me"
          checked={remember}
          onChange={(e) => setRemember(e.target.checked)}
        />
        <button className="pb-button pb-button--accent" type="submit" disabled={busy}>
          {busy ? "One moment…" : "Sign in"}
        </button>
      </form>
      <p className="a-note">
        Accounts are by invitation. First time here? Use the temporary password from your invitation
        email. Can&apos;t get in? Ask your account manager for a new one.
      </p>
    </AuthScene>
  );
}
