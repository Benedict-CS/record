"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { peekAfterLogin } from "@/lib/after-login";
import { AppShell } from "@/components/AppShell";
import { useAuth } from "@/components/AuthProvider";
import { useToast } from "@/components/ToastProvider";

export function LoginPage() {
  const {
    user,
    loading,
    configured,
    signInWithPassword,
  } = useAuth();
  const router = useRouter();
  const { show } = useToast();
  const accountId = useId();
  const passwordId = useId();
  const [account, setAccount] = useState("");
  const [password, setPasswordField] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Already signed in → the ledger, or the delete page if login started there.
  useEffect(() => {
    if (!loading && user) {
      router.replace(peekAfterLogin());
    }
  }, [loading, user, router]);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    const result = await signInWithPassword(account.trim(), password);
    setSubmitting(false);

    if (result.error) {
      setError(result.error);
      return;
    }

    show("登入成功", { variant: "success" });
  }

  return (
    <AppShell title="登入同步" backHref="/more">
      <div className="space-y-4 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4">
        {!configured ? (
          <div className="space-y-2 text-sm text-[var(--muted)]">
            <p>尚未設定 Supabase，目前只能本機記帳。</p>
            <p>
              請在專案根目錄建立 <code>.env.local</code>，並參考 README 完成
              Vercel / Supabase 設定。
            </p>
            <Link
              href="/"
              className="touch-target inline-flex items-center text-[var(--accent)]"
            >
              返回記帳
            </Link>
          </div>
        ) : loading || user ? (
          <p className="text-sm text-[var(--muted)]" role="status">
            {user ? "登入成功，正在進入本月帳本…" : "檢查登入狀態…"}
          </p>
        ) : (
          <form onSubmit={onSubmit} className="space-y-3">
            <p className="text-sm text-[var(--muted)]">
              用帳號和密碼登入，不用 Email。登入後，離線記下的資料會在上線時同步。
            </p>

            <div>
              <label
                htmlFor={accountId}
                className="mb-1 block text-xs text-[var(--muted)]"
              >
                帳號
              </label>
              <input
                id={accountId}
                type="text"
                required
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="next"
                value={account}
                onChange={(event) => setAccount(event.target.value)}
                className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 outline-none focus:border-[var(--accent)]"
                placeholder="你的帳號"
              />
            </div>

            <div>
              <label
                htmlFor={passwordId}
                className="mb-1 block text-xs text-[var(--muted)]"
              >
                密碼（至少 6 碼）
              </label>
              <input
                id={passwordId}
                type="password"
                required
                minLength={6}
                autoComplete="current-password"
                enterKeyHint="done"
                value={password}
                onChange={(event) => setPasswordField(event.target.value)}
                className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 outline-none focus:border-[var(--accent)]"
              />
            </div>

            {error ? (
              <p className="text-sm text-rose-600" role="alert">
                {error}
              </p>
            ) : null}

            <button
              type="submit"
              disabled={submitting}
              className="min-h-12 w-full rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] text-[#0F7A5F] font-semibold shadow-2xs hover:bg-[#D1FAE5] active:scale-[0.99] px-4 text-sm transition disabled:opacity-60"
            >
              {submitting ? "登入中…" : "登入"}
            </button>
          </form>
        )}
      </div>
      <p className="mt-3 text-center text-xs text-[var(--muted)]">
        <Link href="/privacy" className="inline-flex min-h-11 items-center px-2 underline-offset-2 hover:underline">
          隱私權說明
        </Link>
        <span aria-hidden> · </span>
        <Link
          href="/delete-account"
          className="inline-flex min-h-11 items-center px-2 underline-offset-2 hover:underline"
        >
          刪除帳號
        </Link>
      </p>
    </AppShell>
  );
}
