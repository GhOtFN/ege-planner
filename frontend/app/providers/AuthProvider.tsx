"use client";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { AuthScreen } from "../components/AuthScreen";
import { apiFetch, clearTokens, getLastRefreshError, getRefreshToken, logoutSession } from "../lib/api";

export type User = { 
  id: string; 
  email: string | null; 
  username?: string | null;
  role: string; 
  avatar_url?: string | null;
  onboarded?: boolean;
  telegram_id: number | null;
  streak_days?: number;
  exam_dates?: Record<string, string>;
  weekly_template?: any[];
};

type AuthContextValue = {
  user: User | null;
  setUser: (u: User | null) => void;
  refreshUser: () => Promise<void>;
  logout: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue>({
  user: null,
  setUser: () => {},
  refreshUser: async () => {},
  logout: async () => {},
});

export const useAuth = () => useContext(AuthContext);

const PUBLIC_PATHS = ["/diagnostics", "/share"];

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isPublic = PUBLIC_PATHS.some((p) => pathname === p || pathname?.startsWith(p + "/"));
  const [state, setState] = useState<"loading" | "auth" | "app" | "error">("loading");
  const [user, setUser] = useState<User | null>(null);

  const refreshUser = useCallback(async () => {
    try {
      const res = await apiFetch("/auth/me");
      if (res.status === 401) {
        if (getLastRefreshError() === "network") {
          setState("error");
          return;
        }
        clearTokens();
        setUser(null);
        setState("auth");
        return;
      }
      if (!res.ok) {
        // Сервер временно недоступен — не разлогиниваем, даём повторить.
        setState("error");
        return;
      }
      setUser(await res.json());
      setState("app");
    } catch {
      // Сетевая ошибка / холодный старт backend: токены сохраняем.
      setState("error");
    }
  }, []);

  // Проверяем сессию только один раз при старте, а не при каждом переходе.
  // Раньше refresh-токен ротировался на каждой навигации и параллельные
  // запросы выкидывали пользователя на экран входа.
  useEffect(() => {
    if (isPublic) return;

    const hasSession =
      !!getRefreshToken() ||
      (typeof window !== "undefined" && !!localStorage.getItem("access_token")) ||
      (typeof window !== "undefined" && !!sessionStorage.getItem("impersonation_token"));

    if (!hasSession) {
      setState("auth");
      return;
    }

    refreshUser();
  }, [isPublic, refreshUser]);

  useEffect(() => {
    const onUnauthorized = () => {
      setUser(null);
      setState("auth");
    };
    window.addEventListener("auth:unauthorized", onUnauthorized);
    return () => window.removeEventListener("auth:unauthorized", onUnauthorized);
  }, []);

  const logout = useCallback(async () => {
    await logoutSession();
    setUser(null);
    setState("auth");
  }, []);

  if (isPublic) return <>{children}</>;
  if (state === "loading") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="flex flex-col items-center gap-3 text-gray-500">
          <div className="w-8 h-8 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
          <span className="text-sm">Загрузка...</span>
        </div>
      </div>
    );
  }
  if (state === "auth") return <AuthScreen onSuccess={refreshUser} />;
  if (state === "error") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 p-4">
        <div className="bg-white border rounded-2xl shadow-sm p-8 max-w-sm text-center">
          <p className="font-semibold text-gray-800 mb-1">Сервер недоступен</p>
          <p className="text-sm text-gray-500 mb-4">Не удалось проверить сессию. Возможно, backend просыпается.</p>
          <button
            onClick={() => { setState("loading"); refreshUser(); }}
            className="px-5 py-2.5 bg-blue-600 text-white rounded-xl text-sm font-medium"
          >
            Повторить
          </button>
        </div>
      </div>
    );
  }
  return (
    <AuthContext.Provider value={{ user, setUser, refreshUser, logout }}>
      {children}
    </AuthContext.Provider>
  );
}
