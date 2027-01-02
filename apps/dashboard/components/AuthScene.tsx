import type { ReactNode } from "react";
import { LegalFooter } from "./LegalFooter";

/**
 * The way in: our glowing ampersand teetering on its feet, beside the form on a
 * computer and above it on a phone. Always dark, whatever the dashboard is set to.
 */
export function AuthScene({ children }: { children: ReactNode }) {
  return (
    <div className="a-scene">
      <div className="a-stage" aria-hidden="true">
        <div className="a-halo" />
        {/* Two hinges: it tips left on one foot and right on the other. */}
        <div className="a-tip a-tip--left">
          <div className="a-tip a-tip--right">
            <img className="a-glow" src="/ampersand.webp" alt="" width={1000} height={940} />
            <img src="/ampersand.webp" alt="" width={1000} height={940} fetchPriority="high" />
          </div>
        </div>
        <div className="a-floor" />
      </div>
      <div className="a-side">
        <main id="main" className="a-main">
          <p className="d-brand" style={{ margin: 0 }}>
            <span>Proof</span>
            <img src="/ampersand-small.webp" alt="&amp;" width={96} height={90} />
            <span>Batter</span>
          </p>
          {children}
        </main>
        <LegalFooter />
      </div>
    </div>
  );
}
