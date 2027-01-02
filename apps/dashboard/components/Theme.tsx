"use client";

import { useEffect, useState } from "react";
import { THEME_KEY } from "@/lib/theme";
import { Icon } from "./Icon";

type Theme = "light" | "dark";

/** Light or dark, remembered in this browser. */
export function ThemeSwitch() {
  const [theme, setTheme] = useState<Theme>("light");
  useEffect(() => {
    const read = () =>
      setTheme(document.documentElement.dataset.theme === "dark" ? "dark" : "light");
    read();
    // The phone bar and the page each have a switch: keep them in step.
    window.addEventListener("pb-theme", read);
    return () => window.removeEventListener("pb-theme", read);
  }, []);
  const choose = (t: Theme) => {
    document.documentElement.dataset.theme = t;
    try {
      localStorage.setItem(THEME_KEY, t);
    } catch {
      // Private windows may refuse; the choice lasts until the page closes.
    }
    window.dispatchEvent(new Event("pb-theme"));
  };
  return (
    <div className="d-toggle" role="group" aria-label="Appearance">
      <button type="button" aria-pressed={theme === "light"} onClick={() => choose("light")}>
        <Icon name="sun" />
        <span>Light</span>
      </button>
      <button type="button" aria-pressed={theme === "dark"} onClick={() => choose("dark")}>
        <Icon name="moon" />
        <span>Dark</span>
      </button>
    </div>
  );
}
