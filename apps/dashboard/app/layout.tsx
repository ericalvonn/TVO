import type { Metadata, Viewport } from "next";
import { Cormorant_Garamond, Fraunces, Instrument_Sans } from "next/font/google";
import "@pb/ui/styles.css";
import "./dashboard.css";
import { THEME_SCRIPT } from "@/lib/theme";

const display = Cormorant_Garamond({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  variable: "--font-display",
  display: "swap",
});
const body = Instrument_Sans({ subsets: ["latin"], variable: "--font-body", display: "swap" });
// Only for the Proof & Batter name.
const logo = Fraunces({ subsets: ["latin"], variable: "--font-logo", display: "swap" });

export const metadata: Metadata = {
  title: { default: "Proof & Batter", template: "%s · Proof & Batter" },
  robots: { index: false, follow: false },
};
export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // The theme script below may add data-theme before React starts.
    <html
      lang="en"
      className={`${display.variable} ${body.variable} ${logo.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body
        style={{
          ["--pb-font-display" as string]: "var(--font-display), Georgia, serif",
          ["--pb-font-body" as string]: "var(--font-body), system-ui, sans-serif",
          ["--d-font-logo" as string]: "var(--font-logo), Georgia, serif",
        }}
      >
        {children}
      </body>
    </html>
  );
}
