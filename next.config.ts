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
    ],
  },
});

const nextConfig: NextConfig = {
  reactStrictMode: true,
  turbopack: {},
  serverExternalPackages: ["web-push"],
};

export default withPWA(nextConfig);
