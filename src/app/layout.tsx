import type { Metadata, Viewport } from "next";
import { Fraunces, Source_Sans_3 } from "next/font/google";
import { AuthProvider } from "@/components/AuthProvider";
import { BookProvider } from "@/components/BookProvider";
import { ConfirmProvider } from "@/components/ConfirmProvider";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { ToastProvider } from "@/components/ToastProvider";
import { START_RELOAD_SCRIPT } from "@/lib/start-reload";
import "./globals.css";

const display = Fraunces({
  variable: "--font-display",
  subsets: ["latin"],
});

const body = Source_Sans_3({
  variable: "--font-body",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "記帳本",
  description: "離線優先的個人記帳本，支援台幣／馬幣雙帳本",
  applicationName: "記帳本",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    // Dark status-bar text on the light paper background (never black-translucent).
    statusBarStyle: "default",
    title: "記帳本",
  },
  formatDetection: {
    // Amounts and account numbers must not turn into tel: links on iOS.
    telephone: false,
  },
  icons: {
    // app/favicon.ico is picked up by convention and stays first in the list.
    icon: [
      { url: "/icons/favicon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    shortcut: ["/icons/favicon-32.png"],
    apple: [{ url: "/apple-icon.png", sizes: "180x180", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  // Light paper only: the status bar / title bar blends into the app background
  // and OS dark mode never swaps it for a dark colour.
  themeColor: "#f3efe6",
  colorScheme: "only light",
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="zh-Hant"
      className={`${display.variable} ${body.variable}`}
      style={{ colorScheme: "light" }}
    >
      <head>
        <script type="module" async dangerouslySetInnerHTML={{ __html: START_RELOAD_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: START_RELOAD_SCRIPT }} />
      </head>
      <body className="min-h-dvh bg-[var(--paper)] text-[var(--ink)] antialiased">
        <AuthProvider>
          <BookProvider>
            <ToastProvider>
              <ConfirmProvider>
                <ErrorBoundary>{children}</ErrorBoundary>
              </ConfirmProvider>
            </ToastProvider>
          </BookProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
