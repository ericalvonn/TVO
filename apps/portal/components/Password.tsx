"use client";

import { useId, useState, type InputHTMLAttributes } from "react";

/** A password box with a button to see what was typed. */
export function PasswordField({
  label = "Password",
  hint,
  ...props
}: { label?: string; hint?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  const [shown, setShown] = useState(false);
  return (
    <div className="pb-field">
      <label htmlFor={id}>{label}</label>
      {hint && (
        <span className="pb-hint" id={`${id}-hint`}>
          {hint}
        </span>
      )}
      <div className="pb-peek">
        <input
          id={id}
          className="pb-input"
          type={shown ? "text" : "password"}
          aria-describedby={hint ? `${id}-hint` : undefined}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={128}
          required
          {...props}
        />
        <button
          type="button"
          aria-label={`${shown ? "Hide" : "Show"} ${label.toLowerCase()}`}
          onClick={() => setShown(!shown)}
        >
          {shown ? "Hide" : "Show"}
        </button>
      </div>
    </div>
  );
}

export const PASSWORD_HINT =
  "At least 12 characters. Three or four words that don't go together work well.";

/** Talks to the sign-in service. Says what happened in plain words, or null when it worked. */
export async function authCall(path: string, body: object): Promise<string | null> {
  const r = await fetch(`/api/auth/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => null);
  if (r?.ok) return null;
  const d = (await r?.json().catch(() => null)) as {
    code?: string;
    message?: string;
    elsewhere?: string;
  } | null;
  if (d?.code === "TOO_MANY_TRIES")
    return "Too many tries. Wait 15 minutes, or choose “Forgot password?” to create a new one.";
  if (r?.status === 429) return "Too many tries. Please wait a minute.";
  if (d?.code === "WEAK_PASSWORD" && d.message) return d.message;
  if (d?.code === "INVALID_TOKEN")
    return "That link has run out or was already used. Ask for a new one from the sign-in page.";
  if (r?.status === 401 || d?.code === "INVALID_EMAIL")
    return `That email and password don't match. A temporary password works for 7 days; after that, choose “Forgot password?”.${
      d?.elsewhere
        ? ` If you also use another organization's portal, sign in at ${d.elsewhere}`
        : ""
    }`;
  return "That didn't work. Please try again.";
}
