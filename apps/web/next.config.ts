import type { NextConfig } from "next";

/**
 * Where the API runs, when the staff app is deployed in front of it.
 *
 * Set (for example to "https://serandesk-api.onrender.com"), every request to
 * /api/* on this site is passed through to the API. The browser then only
 * ever talks to this one site, so the session cookie is a first-party cookie:
 * Safari, and every browser that blocks third-party cookies, keeps the desk
 * signed in. Without it, a web app and an API on two free hosting domains
 * are two different sites, and an iPhone would sign the desk out on every
 * request. Pair it with NEXT_PUBLIC_API_URL="/api".
 *
 * Unset - local development - nothing is rewritten and the browser calls the
 * API on its own port, as before.
 */
const apiOrigin = process.env.API_ORIGIN?.trim().replace(/\/+$/, '');

const nextConfig: NextConfig = {
  async rewrites() {
    if (!apiOrigin) return [];
    return [{ source: '/api/:path*', destination: `${apiOrigin}/api/:path*` }];
  },
  async headers() {
    return [
      {
        // The service worker is always fetched fresh, so a fix reaches every
        // installed phone on its next visit.
        source: "/sw.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'" },
        ],
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
