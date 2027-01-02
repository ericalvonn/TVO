"use client";

import { use, useEffect, useState, type FormEvent } from "react";
import { PASSWORD_HINT, PasswordField } from "@/components/Password";
import { BrandedPage } from "@/lib/brand";
import { PortalError, call } from "@/lib/portal";

/** The stop after signing in with a temporary password. */
export default function CreatePassword({ params }: { params: Promise<{ org: string }> }) {
  const { org: slug } = use(params);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    call<{ mustCreatePassword: boolean }>("/api/me").then(
      (me) => !me.mustCreatePassword && window.location.replace(`/${slug}`),
      () => window.location.replace(`/${slug}/sign-in`),
    );
  }, [slug]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (password.length < 12) return setError("Use at least 12 characters.");
    setBusy(true);
    try {
      await call("/api/password", { password });
      return window.location.assign(`/${slug}`);
    } catch (e) {
      setError(
        e instanceof PortalError
          ? (e.issues?.map((i) => i.message).join(" ") ?? e.message)
          : "Something went wrong. Please try again.",
      );
    }
    setBusy(false);
  }
  return (
    <BrandedPage slug={slug}>
      {() => (
        <main id="main" className="pb-container" style={{ maxWidth: 440, paddingTop: 40 }}>
          <h1>Create your password</h1>
          <form onSubmit={submit} className="pb-stack" noValidate>
            <p>
              You signed in with a temporary password. Choose your own to finish setting up your
              account. The temporary one stops working.
            </p>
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
            <button className="pb-button pb-button--accent" type="submit" disabled={busy}>
              {busy ? "Saving…" : "Save my password"}
            </button>
          </form>
        </main>
      )}
    </BrandedPage>
  );
}
