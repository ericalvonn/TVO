import type { ReactNode } from "react";
import { LegalFooter } from "./LegalFooter";

/** How deep the ampersand is: one copy of the letter for each slice. */
const SLICES = 22;

/**
 * The way in: a glowing ampersand teetering on its edge, beside the form on a
 * computer and above it on a phone. Always dark, whatever the dashboard is set to.
 */
export function AuthScene({ children }: { children: ReactNode }) {
  return (
    <div className="a-scene">
      <div className="a-stage" aria-hidden="true">
        <div className="a-halo" />
        <div className="a-teeter">
          <div className="a-glow">&amp;</div>
          <div className="a-solid">
            {Array.from({ length: SLICES }, (_, i) => (
              <span
                key={i}
                className={i === SLICES - 1 ? "a-face" : undefined}
                style={{ ["--z" as string]: i - SLICES / 2 }}
              >
                &amp;
              </span>
            ))}
          </div>
        </div>
        <div className="a-floor" />
      </div>
      <div className="a-side">
        <main id="main" className="a-main">
          <p className="d-brand" style={{ margin: 0 }}>
            Proof<span>&amp;</span>Batter
          </p>
          {children}
        </main>
        <LegalFooter />
      </div>
    </div>
  );
}
