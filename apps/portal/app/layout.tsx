import type { Metadata, Viewport } from "next";
import "@pb/ui/styles.css";
import "./portal.css";
import { THEME_SCRIPT } from "@/lib/theme";

export const metadata: Metadata = { title: "Portal", robots: { index: false, follow: false } };
export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // The theme script may add data-theme before React starts.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
