import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "@pb/ui/styles.css";
import "./dashboard.css";
import { THEME_SCRIPT } from "@/lib/theme";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });

export const metadata: Metadata = {
  title: { default: "Proof & Batter", template: "%s · Proof & Batter" },
  robots: { index: false, follow: false },
};
export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // The theme script below may add data-theme before React starts.
    <html lang="en" className={inter.variable} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body
        style={{
          ["--pb-font-display" as string]: "var(--font-inter), system-ui, sans-serif",
          ["--pb-font-body" as string]: "var(--font-inter), system-ui, sans-serif",
        }}
      >
        {children}
      </body>
    </html>
  );
}
