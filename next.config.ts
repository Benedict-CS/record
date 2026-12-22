import type { NextConfig } from "next";
import withPWAInit from "@ducanh2912/next-pwa";

const withPWA = withPWAInit({
  dest: "public",
  disable: process.env.NODE_ENV === "development",
  // Precached document shown when both cache and network miss.
  fallbacks: {
    document: "/offline",
  },
  cacheOnFrontEndNav: true,
  aggressiveFrontEndNavCaching: true,
  reloadOnOnline: false,
  // "/" goes through the same "pages" cache as every other page (below).
  cacheStartUrl: false,
  dynamicStartUrl: false,
  extendDefaultRuntimeCaching: true,
  workboxOptions: {
    disableDevLogs: true,
    // Activate new builds immediately so UI fixes are not stuck behind a
    // waiting service worker. The client detects controllerchange and shows
    // an "有新版本已就緒" banner allowing the user to reload gracefully.
    skipWaiting: true,
    clientsClaim: true,
    runtimeCaching: [
      {
        // Never cache Supabase Auth, REST, or Storage GET responses.
        urlPattern: /^https:\/\/(?:[^/]+\.)?supabase\.co\/.*/i,
        handler: "NetworkOnly",
        method: "GET",
        options: {
          cacheName: "supabase-network-only",
        },
      },
      {
        // OAuth / magic-link callback pages carry one-time codes in the URL;
        // never store or replay them from the "pages" NetworkFirst cache.
        urlPattern: ({ sameOrigin, url }) =>
          sameOrigin && url.pathname.startsWith("/auth/"),
        handler: "NetworkOnly",
        method: "GET",
        options: {
          cacheName: "auth-network-only",
        },
      },
      {
        // Quotes and rates are already cached by the CDN and in localStorage
        // with their own dates; a copy here could show an old price as new.
        urlPattern: ({ sameOrigin, url }) =>
          sameOrigin && url.pathname.startsWith("/api/"),
        handler: "NetworkOnly",
        method: "GET",
        options: {
          // Replaces the next-pwa default rule of the same name.
          cacheName: "apis",
        },
      },
      {
        // In-app navigation payloads. Every page is a static shell (the data
        // lives in IndexedDB), so on a bad connection the stored copy is as
        // good as the network one: stop waiting after 4 seconds.
        urlPattern: ({ request, sameOrigin, url }) =>
          request.headers.get("RSC") === "1" &&
          request.headers.get("Next-Router-Prefetch") !== "1" &&
          sameOrigin &&
          !url.pathname.startsWith("/api/"),
        handler: "NetworkFirst",
        method: "GET",
        options: {
          cacheName: "pages-rsc",
          networkTimeoutSeconds: 4,
          expiration: { maxEntries: 64, maxAgeSeconds: 30 * 24 * 60 * 60 },
        },
      },
      {
        // Page HTML. worker/index.js fills and replaces this cache on every
        // release, so 30 days offline works and never mixes two builds.
        urlPattern: ({ request, sameOrigin }) =>
          sameOrigin && request.mode === "navigate",
        handler: "NetworkFirst",
        method: "GET",
        options: {
          cacheName: "pages",
          networkTimeoutSeconds: 4,
          expiration: { maxEntries: 64, maxAgeSeconds: 30 * 24 * 60 * 60 },
          // /holdings?buyStock=… is the same static page as /holdings.
          matchOptions: { ignoreSearch: true },
        },
      },
    ],
  },
});

/**
 * Headers for every response. The CSP only has directives that cannot break
 * Next's inline scripts or Supabase: no framing, no <base>/form hijacking.
 */
const SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  {
    key: "Content-Security-Policy",
    value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
  },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  turbopack: {},
  serverExternalPackages: ["web-push"],
  async headers() {
    return [
      { source: "/:path*", headers: SECURITY_HEADERS },
      {
        // An HTTP-cached worker would delay every update.
        source: "/sw.js",
        headers: [{ key: "Cache-Control", value: "public, max-age=0, must-revalidate" }],
      },
    ];
  },
};

export default withPWA(nextConfig);
