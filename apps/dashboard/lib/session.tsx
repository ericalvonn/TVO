"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, ApiFailure, type Me } from "./api";

const SessionContext = createContext<{ me: Me; refresh: () => Promise<void> } | null>(null);

// Kept between pages so the frame doesn't blink; every page still checks again.
// Signing out reloads the browser, which empties it.
let last: Me | null = null;

/**
 * Loads the signed-in person. Sends them to sign in, to create their password, or to two-factor, before
 * rendering anything that needs either.
 */
export function SessionGate({
  children,
  allowUnverified = false,
}: {
  children: ReactNode;
  allowUnverified?: boolean;
}) {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(last);

  const refresh = useCallback(async () => {
    try {
      const m = await api<Me>("/api/me");
      if (!allowUnverified && m.mustCreatePassword) {
        last = null;
        router.replace("/create-password");
        return;
      }
      if (!allowUnverified && m.twoFactor.required && !m.twoFactor.verified) {
        last = null;
        router.replace("/two-factor");
        return;
      }
      last = !m.mustCreatePassword && (!m.twoFactor.required || m.twoFactor.verified) ? m : null;
      setMe(m);
    } catch (e) {
      if (e instanceof ApiFailure && e.status === 401) {
        last = null;
        router.replace("/sign-in");
      } else throw e;
    }
  }, [router, allowUnverified]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!me)
    return (
      <p className="pb-container pb-muted" role="status" style={{ paddingTop: 48 }}>
        Loading…
      </p>
    );
  return <SessionContext.Provider value={{ me, refresh }}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const s = useContext(SessionContext);
  if (!s) throw new Error("useSession must be inside SessionGate");
  return s;
}

export async function signOut() {
  await fetch("/api/auth/sign-out", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  window.location.href = "/sign-in";
}
