import type { Metadata, Viewport } from "next";
import { Fraunces, Manrope } from "next/font/google";
import "@pb/ui/styles.css";
import { LegalFooter } from "@/components/LegalFooter";

const display = Fraunces({ subsets: ["latin"], variable: "--font-fraunces", display: "swap" });
const body = Manrope({ subsets: ["latin"], variable: "--font-manrope", display: "swap" });

export const metadata: Metadata = {
  title: { default: "Proof & Batter", template: "%s · Proof & Batter" },
  robots: { index: false, follow: false },
};
export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${body.variable}`}>
      <body
        style={{
          ["--pb-font-display" as string]: "var(--font-fraunces), Georgia, serif",
          ["--pb-font-body" as string]: "var(--font-manrope), system-ui, sans-serif",
        }}
      >
        {children}
        <LegalFooter />
      </body>
    </html>
  );
}
