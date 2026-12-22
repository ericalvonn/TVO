import type { Metadata, Viewport } from "next";
import "@pb/ui/styles.css";

export const metadata: Metadata = { title: "Portal", robots: { index: false, follow: false } };
export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
