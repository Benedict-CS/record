"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { isAuthRetryableFetchError, type User } from "@supabase/supabase-js";
import {
  accountNameError,
  normalizeAccountName,
  signInAccountError,
  toAuthEmail,
} from "@/lib/account-name";
import { formatAuthError, formatDeleteAccountError } from "@/lib/auth-errors";
import { removeLocalAccount } from "@/lib/db/delete-account";
import { setOwnerId } from "@/lib/db/owner";
import { dropPushSubscription } from "@/lib/push/cloud";
import { createClient, isSupabaseConfigured } from "@/lib/supabase/client";
import {
  blockSync,
  resetLocalSyncStatus,
  runSync,
  unblockSync,
  waitForSyncIdle,
} from "@/lib/sync/engine";

type AuthContextValue = {
  user: User | null;
  loading: boolean;
  configured: boolean;
  signInWithPassword: (
    account: string,
    password: string,
  ) => Promise<{ error?: string }>;
  signUpWithPassword: (
    account: string,
    password: string,
  ) => Promise<{ error?: string; needsEmailConfirm?: boolean }>;
  setPassword: (password: string) => Promise<{ error?: string }>;
  signOut: () => Promise<void>;
  deleteAccount: () => Promise<{ error?: string }>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

/** Returns why it failed, or null when the account is gone. */
async function deleteCloudAccount(
  supabase: ReturnType<typeof createClient>,
): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  // The server also removes the backups and month-end totals it keeps.
  const response = await fetch("/api/account", {
    method: "DELETE",
    headers: { authorization: `Bearer ${data.session?.access_token ?? ""}` },
  });
  if (response.status === 503) {
    // No service key on this server, so it keeps no files either.
    const { error } = await supabase.rpc("delete_own_account");
    return error ? `${error.code ?? ""} ${error.message ?? ""}` : null;
  }
  const body = (await response.json().catch(() => null)) as
    | { deleted?: boolean; error?: string }
    | null;
  return response.ok && body?.deleted ? null : (body?.error ?? "");
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const configured = isSupabaseConfigured();
  const [user, setUser] = useState<User | null>(null);
  const [authResolved, setAuthResolved] = useState(false);
  // When Supabase is not configured there is no session to wait for, so the
  // loading flag is derived from `configured` instead of being written into
  // state from an effect.
  const loading = configured && !authResolved;

  useEffect(() => {
    if (!configured) return;

    const supabase = createClient();
    let mounted = true;

    // 1. Read cached local session immediately (~2ms) so offline / weak-network boots never hang
    void supabase.auth.getSession().then(({ data, error }) => {
      if (!mounted) return;
      if (!data.session && isAuthRetryableFetchError(error)) {
        // Offline with an expired token: the session is still stored and will
        // refresh once the network is back. This is not a sign-out, so keep
        // showing this account's ledger instead of an empty logged-out one.
        setAuthResolved(true);
        return;
      }
      const sessionUser = data.session?.user ?? null;
      setOwnerId(sessionUser?.id ?? null);
      setUser(sessionUser);
      setAuthResolved(true);
    });

    // 2. Verify with Auth server quietly in the background
    void supabase.auth.getUser().then(({ data, error }) => {
      if (!mounted) return;
      if (error) {
        const msg = (error.message ?? "").toLowerCase();
        if (
          !msg.includes("auth session missing") &&
          !msg.includes("session missing")
        ) {
          // Keep cached local session on transient network errors so offline mode still works
          return;
        }
      }
      const next = data.user ?? null;
      setOwnerId(next?.id ?? null);
      setUser(next);
      setAuthResolved(true);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      const next = session?.user ?? null;
      // Also sent when the refresh merely failed offline; getSession above
      // knows which it was. A real sign-out arrives as SIGNED_OUT.
      if (!next && event === "INITIAL_SESSION") return;
      setOwnerId(next?.id ?? null);
      setUser(next);
      setAuthResolved(true);
      // Pull this account's ledger when a session appears. Token refreshes
      // fire hourly and must not start a sync each time.
      if (next && (event === "SIGNED_IN" || event === "INITIAL_SESSION")) {
        void runSync();
      } else if (!next && event === "SIGNED_OUT") {
        resetLocalSyncStatus();
      }
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, [configured]);

  const signInWithPassword = useCallback(
    async (account: string, password: string) => {
      if (!isSupabaseConfigured()) {
        return { error: "尚未設定 Supabase 環境變數" };
      }
      const problem = signInAccountError(account);
      if (problem) return { error: problem };
      const supabase = createClient();
      const { error } = await supabase.auth.signInWithPassword({
        email: toAuthEmail(account),
        password,
      });
      if (error) return { error: formatAuthError(error.message) };
      return {};
    },
    [],
  );

  const signUpWithPassword = useCallback(
    async (account: string, password: string) => {
      if (!isSupabaseConfigured()) {
        return { error: "尚未設定 Supabase 環境變數" };
      }
      const problem = accountNameError(account);
      if (problem) return { error: problem };
      const username = normalizeAccountName(account);
      const supabase = createClient();
      const redirectTo = `${window.location.origin}/auth/callback`;
      const { data, error } = await supabase.auth.signUp({
        email: toAuthEmail(username),
        password,
        options: {
          emailRedirectTo: redirectTo,
          data: { username },
        },
      });
      if (error) return { error: formatAuthError(error.message) };
      // When "Confirm email" is on, session may be null until the user clicks
      // the confirmation link. When it is off, session is present immediately.
      return { needsEmailConfirm: !data.session };
    },
    [],
  );

  const setPassword = useCallback(async (password: string) => {
    if (!isSupabaseConfigured()) {
      return { error: "尚未設定 Supabase 環境變數" };
    }
    const supabase = createClient();
    const { error } = await supabase.auth.updateUser({ password });
    if (error) return { error: formatAuthError(error.message) };
    return {};
  }, []);

  const signOut = useCallback(async () => {
    if (!isSupabaseConfigured()) return;
    const supabase = createClient();
    blockSync();
    try {
      await waitForSyncIdle();
      // Offline with an expired token the library keeps the session, and the
      // next start would be signed in again. Say so instead of「已登出」.
      // It keeps trying for half a minute; a stored valid session reads at once.
      const stuck = await Promise.race([
        supabase.auth.getSession().then(({ error }) => isAuthRetryableFetchError(error)),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 6000)),
      ]);
      if (stuck) {
        throw new Error("現在連不上網路，還沒登出。連上後再試一次。");
      }
      // Not longer than a moment: a slow network must not hold up the sign-out.
      await Promise.race([
        dropPushSubscription(),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
      // Only this device; the default would sign out every other one too.
      await supabase.auth.signOut({ scope: "local" });
      setOwnerId(null);
      setUser(null);
      resetLocalSyncStatus();
    } finally {
      unblockSync();
    }
  }, []);

  const deleteAccount = useCallback(async () => {
    if (!isSupabaseConfigured()) {
      return { error: "尚未設定 Supabase 環境變數" };
    }
    const supabase = createClient();
    const {
      data: { user: current },
    } = await supabase.auth.getUser();
    if (!current) return { error: "尚未登入，請先登入再刪除帳號" };

    blockSync();
    try {
      await waitForSyncIdle();
      const failure = await deleteCloudAccount(supabase);
      if (failure !== null) return { error: formatDeleteAccountError(failure) };

      let localError: string | undefined;
      try {
        await removeLocalAccount(current.id);
      } catch {
        localError =
          "雲端帳號已刪除，但這台有一部分紀錄清不掉。請到瀏覽器清除這個網站的資料。";
      }
      await dropPushSubscription();
      await supabase.auth.signOut().catch(() => undefined);
      setOwnerId(null);
      setUser(null);
      resetLocalSyncStatus();
      return localError ? { error: localError } : {};
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "";
      return { error: formatDeleteAccountError(message) };
    } finally {
      unblockSync();
    }
  }, []);

  const value = useMemo(
    () => ({
      user,
      loading,
      configured,
      signInWithPassword,
      signUpWithPassword,
      setPassword,
      signOut,
      deleteAccount,
    }),
    [
      user,
      loading,
      configured,
      signInWithPassword,
      signUpWithPassword,
      setPassword,
      signOut,
      deleteAccount,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within AuthProvider");
  }
  return ctx;
}
