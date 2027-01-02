"use client";

import { useEffect, useState } from "react";
import { AuthScene } from "@/components/AuthScene";
import { PASSWORD_HINT, PasswordField } from "@/components/Password";
import { Messages, useAction } from "@/components/ui";
import { api } from "@/lib/api";
import { SessionGate, signOut, useSession } from "@/lib/session";

/** The stop after signing in with a temporary password. */
function CreatePassword() {
  const { me } = useSession();
  const [password, setPassword] = useState("");
  const act = useAction();
  useEffect(() => {
    if (!me.mustCreatePassword) window.location.replace("/");
  }, [me]);
  return (
    <>
      <h1>
        Create your password<i>.</i>
      </h1>
      <form
        className="pb-stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void act.run(async () => {
            await api("/api/password", { body: { password } });
            window.location.assign("/");
          });
        }}
      >
        <p className="pb-muted">
          You signed in with a temporary password. Choose your own to finish setting up your
          account. The temporary one stops working.
        </p>
        <Messages error={act.error} done={act.done} />
        <input type="hidden" autoComplete="username" value={me.user.email} readOnly />
        <PasswordField
          label="New password"
          hint={PASSWORD_HINT}
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <button className="pb-button pb-button--accent" type="submit" disabled={act.busy}>
          {act.busy ? "Saving…" : "Save my password"}
        </button>
      </form>
      <p className="a-note">
        Signed in as {me.user.email}.{" "}
        <button type="button" className="a-text" onClick={() => void signOut()}>
          Sign out
        </button>
      </p>
    </>
  );
}

export default function Page() {
  return (
    <AuthScene>
      <SessionGate allowUnverified>
        <CreatePassword />
      </SessionGate>
    </AuthScene>
  );
}
