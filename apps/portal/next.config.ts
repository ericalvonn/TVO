import type { NextConfig } from "next";

const API_URL = process.env.API_URL ?? "http://localhost:4000";

/**
 * The browser talks to /api on this app's own origin and Next forwards it to
 * the API service, so sign-in cookies are first-party on every host.
 */
const nextConfig: NextConfig = {
  transpilePackages: ["@pb/ui"],
  poweredByHeader: false,
  async rewrites() {
    return [
      { source: "/api/:path*", destination: `${API_URL}/api/:path*` },
      // Booking and event pages host the same widgets clients embed on their sites.
      { source: "/widgets/:path*", destination: `${API_URL}/widgets/:path*` },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          // No framing, no plugins, no forms posting elsewhere, no <base> tricks.
          // Scripts aren't restricted yet: Next's inline scripts would need nonces.
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'",
          },
          ...(process.env.NODE_ENV === "production"
            ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }]
            : []),
        ],
      },
    ];
  },
};

export default nextConfig;
