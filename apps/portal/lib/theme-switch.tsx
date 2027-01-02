"use client";

import { useSyncExternalStore } from "react";
import type { PortalTheme } from "@pb/ui/portal-theme";
import { Icon } from "./icon";
import { THEME_KEY } from "./theme";

const CHANGED = "pb-theme";

export function useTheme(): PortalTheme {
  return useSyncExternalStore(
    (again) => {
      window.addEventListener(CHANGED, again);
      return () => window.removeEventListener(CHANGED, again);
    },
    () => (document.documentElement.dataset.theme === "dark" ? "dark" : "light"),
    () => "light",
  );
}

/** Light or dark, remembered in this browser. */
export function ThemeSwitch() {
  const theme = useTheme();
  const choose = (t: PortalTheme) => {
    document.documentElement.dataset.theme = t;
    try {
      localStorage.setItem(THEME_KEY, t);
    } catch {
      // Private windows may refuse; the choice lasts until the page closes.
    }
    window.dispatchEvent(new Event(CHANGED));
  };
  return (
    <div className="p-theme" role="group" aria-label="Appearance">
      {(["light", "dark"] as const).map((t) => (
        <button key={t} type="button" aria-pressed={theme === t} onClick={() => choose(t)}>
          <Icon name={t === "light" ? "sun" : "moon"} />
          <span className="pb-sr">{t === "light" ? "Light" : "Dark"}</span>
        </button>
      ))}
    </div>
  );
}
