"use client";

import { LegalFooter } from "@/components/LegalFooter";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { QrCode } from "@/components/QrCode";
import { Alert, Field } from "@/components/ui";
import { api, ApiFailure } from "@/lib/api";
import { SessionGate, signOut, useSession } from "@/lib/session";

function TwoFactor() {
  const { me } = useSession();
  const router = useRouter();
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [code, setCode] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!me.twoFactor.required || me.twoFactor.verified) router.replace("/");
  }, [me, router]);

  async function begin() {
    setError(null);
    try {
      setSetup(await api("/api/two-factor/setup", { body: {} }));
    } catch (e) {
      setError(e instanceof ApiFailure ? e.message : "Something went wrong.");
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (!me.twoFactor.enrolled) {
        const r = await api<{ recoveryCodes: string[] }>("/api/two-factor/confirm", {
          body: { code },
        });
        setRecoveryCodes(r.recoveryCodes);
      } else {
        await api("/api/two-factor/verify", {
          body: useRecovery ? { recoveryCode: code } : { code },
        });
        router.replace("/");
      }
    } catch (err) {
      setError(err instanceof ApiFailure ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  if (recoveryCodes) {
    return (
      <div className="pb-stack">
        <h1>Two-factor sign-in is on</h1>
        <p>
          Save these recovery codes somewhere safe, like a password manager. Each one works once if
          you lose your phone.
        </p>
        <ul
          className="pb-card"
          style={{ fontFamily: "ui-monospace, monospace", columns: 2, listStyle: "none" }}
          aria-label="Recovery codes"
        >
          {recoveryCodes.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        <button
          className="pb-button pb-button--accent"
          type="button"
          onClick={() => (window.location.href = "/")}
        >
          I&apos;ve saved my codes
        </button>
      </div>
    );
  }

  const enrolled = me.twoFactor.enrolled;
  return (
    <div className="pb-stack">
      <p className="pb-eyebrow">Keeping your organization safe</p>
      <h1>{enrolled ? "Enter your code" : "Set up two-factor sign-in"}</h1>
      {!enrolled && !setup && (
        <>
          <p>
            Because you can manage people and settings, we ask for a code from an authenticator app
            (such as Google Authenticator, Microsoft Authenticator or 1Password) each time you sign
            in.
          </p>
          {error && <Alert kind="error">{error}</Alert>}
          <button
            className="pb-button pb-button--accent"
            type="button"
            onClick={() => void begin()}
          >
            Set up my authenticator
          </button>
        </>
      )}
      {!enrolled && setup && (
        <div className="pb-card pb-stack">
          <p>
            <strong>1.</strong> In your authenticator app, add an account and scan this code:
          </p>
          <QrCode value={setup.otpauthUri} label="QR code for your authenticator app" />
          <p>
            On your phone now? <a href={setup.otpauthUri}>Open this in your authenticator app</a>.
            Can&apos;t scan? Type this setup key, and choose &ldquo;time-based&rdquo; if the app
            asks:
          </p>
          <p
            style={{
              fontFamily: "ui-monospace, monospace",
              fontSize: "1.05rem",
              wordBreak: "break-all",
            }}
            aria-label="Setup key"
          >
            {setup.secret.match(/.{1,4}/g)?.join(" ")}
          </p>
          <p>
            <strong>2.</strong> Enter the 6-digit code it shows.
          </p>
        </div>
      )}
      {(enrolled || setup) && (
        <form onSubmit={submit} className="pb-stack" noValidate>
          {error && <Alert kind="error">{error}</Alert>}
          <Field
            label={useRecovery ? "Recovery code" : "6-digit code"}
            inputMode={useRecovery ? "text" : "numeric"}
            autoComplete="one-time-code"
            pattern={useRecovery ? undefined : "[0-9]{6}"}
            maxLength={useRecovery ? 20 : 6}
            required
            value={code}
            onChange={(e) => setCode(e.target.value.trim())}
          />
          <div className="pb-row">
            <button className="pb-button pb-button--accent" type="submit" disabled={busy || !code}>
              {enrolled ? "Continue" : "Turn on two-factor sign-in"}
            </button>
            {enrolled && (
              <button
                className="pb-button pb-button--quiet"
                type="button"
                onClick={() => {
                  setUseRecovery(!useRecovery);
                  setCode("");
                }}
              >
                {useRecovery ? "Use my authenticator instead" : "Use a recovery code"}
              </button>
            )}
          </div>
        </form>
      )}
      <p>
        <button type="button" className="pb-button pb-button--quiet" onClick={() => void signOut()}>
          Sign out
        </button>
      </p>
    </div>
  );
}

export default function Page() {
  return (
    <>
      <main id="main" className="pb-container" style={{ maxWidth: 520, paddingTop: 56 }}>
        <SessionGate allowUnverified>
          <TwoFactor />
        </SessionGate>
      </main>
      <LegalFooter />
    </>
  );
}
