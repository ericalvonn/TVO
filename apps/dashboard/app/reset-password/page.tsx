"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { AuthScene } from "@/components/AuthScene";
import { PASSWORD_HINT, PasswordField, authCall } from "@/components/Password";
import { Alert } from "@/components/ui";

/** Opened from the link in a "Forgot password?" email. */
export default function ResetPassword() {
  const [token, setToken] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const found = new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
    setToken((was) => was ?? found);
    // Out of the address bar and the browser's history.
    window.history.replaceState(null, "", window.location.pathname);
  }, []);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (password.length < 12) return setError("Use at least 12 characters.");
    setBusy(true);
    const problem = await authCall("reset-password", { newPassword: password, token });
    if (!problem) return window.location.assign("/sign-in?saved=1");
    setError(problem);
    setBusy(false);
  }
  return (
    <AuthScene>
      <h1>
        Create a new password<i>.</i>
      </h1>
      {token === "" ? (
        <Alert kind="error">This page opens from the link in your email.</Alert>
      ) : (
        <form onSubmit={submit} className="pb-stack" noValidate>
          {error && <Alert kind="error">{error}</Alert>}
          <PasswordField
            label="New password"
            hint={PASSWORD_HINT}
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <button className="pb-button pb-button--accent" type="submit" disabled={busy || !token}>
            {busy ? "Saving…" : "Save my password"}
          </button>
        </form>
      )}
      <p className="a-note">
        <Link href="/sign-in">Back to sign in</Link>
      </p>
    </AuthScene>
  );
}
