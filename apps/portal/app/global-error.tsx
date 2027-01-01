"use client";

import * as Sentry from "@sentry/nextjs";
import { useEffect } from "react";
import "@pb/ui/styles.css";

/** Shown when a page breaks. It replaces the whole layout, so it brings its own. */
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);
  return (
    <html lang="en">
      <body>
        <title>Something went wrong</title>
        <main id="main" className="pb-container" style={{ maxWidth: 520, paddingTop: 72 }}>
          <h1>Something went wrong</h1>
          <p>This page stopped working. Nothing you saved before this is lost.</p>
          <button
            type="button"
            className="pb-button pb-button--accent"
            onClick={() => window.location.reload()}
          >
            Load the page again
          </button>
        </main>
      </body>
    </html>
  );
}
