import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Test builds go to their own folder so they never disturb a running `next dev`.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  output: "standalone",
  poweredByHeader: false,
  reactStrictMode: true,
  serverExternalPackages: ["postgres"],
  // Marketing screenshots are stored as PNG and served as AVIF or WebP (feature 07 §10.4).
  images: { formats: ["image/avif", "image/webp"] },
  // Stops `next dev` from appending its own rules block to our hand-written CLAUDE.md.
  agentRules: false,
  // The files this route reads at run time are not found by Next's file tracing, so say so (V3 feature 13 §3): the
  // readiness check compares the database with the migrations list that ships with the build.
  outputFileTracingIncludes: {
    "/api/health/ready": ["./drizzle/migrations/meta/_journal.json"],
  },
  async headers() {
    return [
      // Security headers on every response (V3 feature 13 §9, ADR 0024). The Content-Security-Policy here is the
      // part that needs no per-request nonce: no framing, no plugins, no foreign base or form targets. A strict
      // `script-src` is a separate change. HSTS is set by Caddy, which terminates TLS. The microphone is the one
      // powerful feature the app uses (voice capture and dictation); everything else is off.
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(), geolocation=(), payment=(), usb=(), microphone=(self)",
          },
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'",
          },
        ],
      },
      // The offline worker (feature 03): always revalidated, and allowed to control the whole app.
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
    ];
  },
};

export default nextConfig;
