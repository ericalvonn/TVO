"use client";

import { use, useEffect, useState, type FormEvent } from "react";
import { PASSWORD_HINT, PasswordField, authCall } from "@/components/Password";
import { BrandedPage } from "@/lib/brand";

/** Opened from the link in a "Forgot password?" email. */
export default function ResetPassword({ params }: { params: Promise<{ org: string }> }) {
  const { org: slug } = use(params);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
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
    if (!problem) return window.location.assign(`/${slug}/sign-in?saved=1`);
    setError(problem);
    setBusy(false);
  }
  return (
    <BrandedPage slug={slug}>
      {() => (
        <main id="main" className="pb-container" style={{ maxWidth: 440, paddingTop: 40 }}>
          <h1>Create a new password</h1>
          <form onSubmit={submit} className="pb-stack" noValidate>
            <p>Choose the password you&apos;ll use from now on.</p>
            {token === "" && (
              <div className="pb-alert pb-alert--error" role="alert">
                This page opens from the link in your email.
              </div>
            )}
            {error && (
              <div className="pb-alert pb-alert--error" role="alert">
                {error}
              </div>
            )}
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
        </main>
      )}
    </BrandedPage>
  );
}
