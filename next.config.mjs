import path from "node:path";

export function supabaseConnectSources(configuredUrl) {
  if (!configuredUrl) return [];
  const url = new URL(configuredUrl);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL must be a credential-free HTTP(S) origin.");
  }
  return [url.origin, `${url.protocol === "https:" ? "wss:" : "ws:"}//${url.host}`];
}

/**
 * Turbopack deliberately rejects output directories outside its project root.
 * Keep this setting relative and use `npm run build:isolated` when a synced
 * checkout needs its build artifacts kept in a temporary workspace.
 */
export function resolveNextDistDir(configuredDistDir) {
  if (!configuredDistDir) return ".next";
  if (path.isAbsolute(configuredDistDir)) {
    throw new Error(
      "NEXT_DIST_DIR must be relative. Turbopack cannot build outside the project root; use `npm run build:isolated` instead.",
    );
  }

  return configuredDistDir;
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // One standalone server image for the local demo and the future Azure target.
  output: "standalone",
  // Do not advertise the framework via X-Powered-By (information disclosure).
  poweredByHeader: false,
  // Defaults to `.next` so CI/Vercel are unaffected. For synced checkouts,
  // `build:isolated` creates a temporary copy rather than escaping this root.
  distDir: resolveNextDistDir(process.env.NEXT_DIST_DIR),
  async redirects() {
    // Intake and Launch merged into one "New campaign" flow; old links still work.
    return [
      { source: "/intake", destination: "/campaigns/new", permanent: false },
      { source: "/launch", destination: "/campaigns/new?roles=several", permanent: false },
    ];
  },
  async headers() {
    // Security headers for a console that renders candidate PII. Pages get
    // their Content-Security-Policy from src/proxy.ts (a nonce per request,
    // src/lib/csp.ts); API answers (JSON, files) get one that allows nothing.
    const isProd = process.env.NODE_ENV === "production";
    const localHttpApp = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(process.env.NEXT_PUBLIC_APP_URL ?? "");
    // Validates NEXT_PUBLIC_SUPABASE_URL at build time (a credential-free origin).
    supabaseConnectSources(process.env.NEXT_PUBLIC_SUPABASE_URL);
    const apiCsp = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=()" },
          ...(isProd && !localHttpApp
            ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" }]
            : []),
        ],
      },
      {
        source: "/api/:path*",
        headers: [{ key: "Content-Security-Policy", value: apiCsp }],
      },
      {
        source: "/unsubscribe/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      {
        source: "/api/unsubscribe/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
    ];
  },
};

export default nextConfig;
