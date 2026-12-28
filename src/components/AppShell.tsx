"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { useBook } from "@/components/BookProvider";
import { BookSwitcher } from "@/components/BookSwitcher";
import { InstallPrompt } from "@/components/InstallPrompt";
import { PwaUpdatePrompt } from "@/components/PwaUpdatePrompt";
import { QuickAddFab } from "@/components/QuickAddFab";
import { SyncBadge, SyncBootBanner } from "@/components/SyncBadge";

const NAV = [
  { href: "/", label: "記帳", match: "exact" as const },
  { href: "/calendar", label: "日曆", match: "prefix" as const },
  { href: "/holdings", label: "存款", match: "prefix" as const },
  { href: "/reports", label: "報表", match: "prefix" as const },
  { href: "/more", label: "更多", match: "more" as const },
];

const MORE_PREFIXES = [
  "/more",
  "/today",
  "/accounts",
  "/categories",
  "/budgets",
  "/notifications",
  "/backup",
  "/login",
  "/settings",
  "/books",
  "/templates",
  "/search",
  "/pending",
  "/recurring",
  "/privacy",
  "/delete-account",
];

function isActive(pathname: string, item: (typeof NAV)[number]) {
  if (item.match === "exact") return pathname === "/";
  if (item.match === "more") {
    return MORE_PREFIXES.some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
    );
  }
  return pathname === item.href || pathname.startsWith(`${item.href}/`);
}

export function AppShell({
  children,
  title,
  backHref,
}: {
  children: ReactNode;
  title: string;
  backHref?: string;
}) {
  const pathname = usePathname();
  const { ready } = useBook();

  return (
    <div
      // Set until the app has started, also in the static HTML: see start-reload.ts.
      data-starting={ready ? undefined : true}
      className="app-frame min-h-dvh w-full lg:pl-[var(--side-nav-width)]"
    >
      <a
        href="#main-content"
        className="sr-only rounded-xl bg-[var(--surface)] px-4 py-3 text-sm font-medium text-[var(--accent)] focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[90]"
      >
        跳到主要內容
      </a>

      {/* Desktop (lg+) side rail; phones and tablets use the bottom tab bar below. */}
      <nav
        className="side-nav fixed inset-y-0 left-0 z-40 hidden w-[var(--side-nav-width)] flex-col border-r border-[var(--line)] bg-[var(--surface)]/80 px-3 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] backdrop-blur-md lg:flex"
        aria-label="主要導覽"
      >
        <Link
          href="/"
          className="mb-6 flex min-h-11 items-center gap-2.5 rounded-xl px-2.5"
        >
          <span
            className="h-7 w-7 shrink-0 rounded-full border-[5px] border-[var(--accent)] bg-[var(--surface)]"
            aria-hidden
          />
          <span className="font-[family-name:var(--font-display)] text-lg font-semibold tracking-tight text-[var(--ink)]">
            記帳本
          </span>
        </Link>
        <ul className="flex flex-col gap-1">
          {NAV.map((item) => {
            const active = isActive(pathname, item);
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={[
                    "flex min-h-11 items-center gap-3 rounded-xl border px-3 text-sm transition-colors",
                    active
                      ? "border-[#A7F3D0] bg-[#ECFDF5] font-semibold text-[var(--accent)] shadow-2xs"
                      : "border-transparent text-[var(--muted)] hover:bg-[var(--paper)] hover:text-[var(--ink)]",
                  ].join(" ")}
                >
                  <span
                    className={[
                      "h-4 w-1 rounded-full transition-colors",
                      active ? "bg-[var(--accent)]" : "bg-transparent",
                    ].join(" ")}
                    aria-hidden
                  />
                  {item.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="app-shell mx-auto flex min-h-full w-full max-w-lg flex-col px-4 pt-[max(1rem,env(safe-area-inset-top))] md:max-w-3xl md:px-6 lg:pt-8 xl:max-w-5xl xl:px-8">
        <header className="mb-3 space-y-2">
          <div className="flex items-start justify-between gap-2 sm:gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex min-h-9 min-w-0 items-center gap-2">
                {backHref ? (
                  <Link
                    href={backHref}
                    className="tap-area -ml-1 inline-flex min-h-9 min-w-11 shrink-0 items-center gap-0.5 px-1 text-sm font-medium text-[var(--accent)] hover:underline"
                  >
                    ‹ 返回
                  </Link>
                ) : null}
                <BookSwitcher
                  fallback={
                    backHref ? null : (
                      <p className="text-[10px] tracking-[0.18em] text-[var(--muted)] lg:hidden">
                        記帳本
                      </p>
                    )
                  }
                />
              </div>
              <h1 className="mt-1 truncate text-xl font-semibold tracking-tight text-[var(--ink)] sm:text-2xl">
                {title}
              </h1>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1">
              <div className="flex items-center gap-1.5">
                {pathname !== "/search" ? (
                  <Link
                    href="/search"
                    aria-label="搜尋"
                    title="快速搜尋"
                    className="tap-area inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--line)] bg-[var(--surface)] text-[var(--muted)] transition hover:text-[var(--ink)] active:scale-95"
                  >
                    <svg
                      className="h-4 w-4"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      strokeWidth={2}
                      aria-hidden
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
                      />
                    </svg>
                  </Link>
                ) : null}
                <SyncBadge />
              </div>
            </div>
          </div>
          <SyncBootBanner />
          <div className="space-y-2 empty:hidden">
            <PwaUpdatePrompt />
            <InstallPrompt />
          </div>
        </header>

        <main
          id="main-content"
          tabIndex={-1}
          className="app-shell-main flex-1 pb-[calc(var(--bottom-nav-height)+4.5rem+env(safe-area-inset-bottom))] outline-none lg:pb-24"
        >
          {children}
        </main>

        <QuickAddFab />

        <nav
          className="bottom-nav fixed inset-x-0 bottom-0 z-40 border-t border-[var(--line)] bg-[var(--paper)]/95 backdrop-blur-md lg:hidden"
          aria-label="主要導覽"
        >
          <div className="mx-auto grid max-w-lg grid-cols-5 px-1 md:max-w-3xl">
            {NAV.map((item) => {
              const active = isActive(pathname, item);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={[
                    "flex min-h-12 flex-col items-center justify-center gap-0.5 px-1 py-2 text-center text-[11px] leading-tight transition-colors sm:text-xs",
                    active
                      ? "font-semibold text-[var(--accent)]"
                      : "text-[var(--muted)] active:text-[var(--ink)]",
                  ].join(" ")}
                  aria-current={active ? "page" : undefined}
                >
                  <span
                    className={[
                      "h-1 w-4 rounded-full transition-colors",
                      active ? "bg-[var(--accent)]" : "bg-transparent",
                    ].join(" ")}
                    aria-hidden
                  />
                  {item.label}
                </Link>
              );
            })}
          </div>
        </nav>
      </div>
    </div>
  );
}
