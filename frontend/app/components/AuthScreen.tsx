"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Eye, EyeOff, AtSign, LockKeyhole, ArrowRight, ArrowLeft,
  Send, Smartphone, Loader2, RefreshCw, CheckCircle2,
} from "lucide-react";
import { API_URL, storeTokens } from "../lib/api";

type Mode = "telegram" | "password";

type TgStart = {
  token: string;
  bot_username: string;
  deep_link: string;
  expires_in: number;
};

export function AuthScreen({ onSuccess }: { onSuccess: () => void }) {
  const [mode, setMode] = useState<Mode>("telegram");

  // --- Telegram ---
  const [tg, setTg] = useState<TgStart | null>(null);
  const [tgWaiting, setTgWaiting] = useState(false);
  const [tgStarting, setTgStarting] = useState(false);
  const [tgError, setTgError] = useState<string | null>(null);
  const [tgDone, setTgDone] = useState(false);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollStartedAt = useRef(0);
  const pollToken = useRef<string | null>(null);

  // --- Логин и пароль ---
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const stopPolling = useCallback(() => {
    if (pollTimer.current) {
      clearTimeout(pollTimer.current);
      pollTimer.current = null;
    }
  }, []);

  useEffect(() => stopPolling, [stopPolling]);

  const pollStatus = useCallback(async (token: string, ttlMs: number) => {
    if (pollToken.current !== token) return;
    if (Date.now() - pollStartedAt.current > ttlMs) {
      setTgWaiting(false);
      setTgError("Время ожидания истекло. Запросите новую ссылку.");
      return;
    }
    try {
      const res = await fetch(`${API_URL}/auth/telegram/status?token=${encodeURIComponent(token)}`);
      const data = await res.json().catch(() => ({}));
      if (pollToken.current !== token) return;
      if (!res.ok) {
        if (res.status === 404 || res.status === 409) {
          setTgWaiting(false);
          setTgError(data.detail || "Ссылка для входа недействительна. Запросите новую.");
          return;
        }
        // временная ошибка сервера — пробуем ещё раз
      } else if (data.status === "confirmed" && data.access_token) {
        stopPolling();
        setTgDone(true);
        storeTokens(data.access_token, data.refresh_token);
        // небольшая пауза, чтобы пользователь увидел подтверждение
        setTimeout(() => onSuccess(), 350);
        return;
      } else if (data.status === "expired") {
        stopPolling();
        setTgWaiting(false);
        setTgError("Ссылка устарела. Запросите новую.");
        return;
      }
    } catch {
      // сеть моргнула — продолжаем опрос
    }
    pollTimer.current = setTimeout(() => pollStatus(token, ttlMs), 2000);
  }, [onSuccess, stopPolling]);

  async function startTelegram() {
    setTgError(null);
    setTgStarting(true);
    stopPolling();
    pollToken.current = null;
    try {
      const res = await fetch(`${API_URL}/auth/telegram/start`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || "Не удалось начать вход через Telegram");
      }
      const start: TgStart = data;
      setTg(start);
      setTgWaiting(true);
      setTgDone(false);
      pollToken.current = start.token;
      pollStartedAt.current = Date.now();
      // Открываем Telegram сразу (на телефоне откроется приложение).
      window.open(start.deep_link, "_blank", "noopener,noreferrer");
      pollStatus(start.token, (start.expires_in || 600) * 1000);
    } catch (err: any) {
      setTgError(err.message || "Ошибка авторизации через Telegram");
    } finally {
      setTgStarting(false);
    }
  }

  async function submitPassword(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const identifier = login.trim();
    if (!identifier) {
      setError("Введите логин");
      return;
    }
    if (!password) {
      setError("Введите пароль");
      return;
    }

    setLoading(true);
    try {
      const res = await fetch(`${API_URL}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ login: identifier, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || "Не удалось войти. Проверьте данные.");
      }
      storeTokens(data.access_token, data.refresh_token);
      onSuccess();
    } catch (err: any) {
      setError(err.message || "Ошибка авторизации");
    } finally {
      setLoading(false);
    }
  }

  function switchMode(next: Mode) {
    setMode(next);
    setError(null);
    setTgError(null);
    if (next !== "telegram") {
      stopPolling();
      pollToken.current = null;
      setTgWaiting(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-gradient-to-br from-sky-50 via-gray-50 to-indigo-50 p-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-6">
          <div className="mx-auto w-14 h-14 rounded-2xl bg-blue-600 text-white flex items-center justify-center shadow-lg shadow-blue-600/20 mb-3">
            {mode === "telegram" ? <Send size={26} /> : <LockKeyhole size={26} />}
          </div>
          <h1 className="text-2xl font-bold text-gray-800">
            {mode === "telegram" ? "Вход в ЕГЭ-Планер" : "Вход по логину и паролю"}
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            {mode === "telegram"
              ? "Быстрый и безопасный вход через Telegram"
              : "Для существующих аккаунтов с паролем"}
          </p>
        </div>

        {mode === "telegram" ? (
          <div className="bg-white p-6 rounded-2xl shadow-xl shadow-gray-200/60 space-y-4 border border-gray-100">
            {!tgWaiting && !tgDone && (
              <>
                <div className="space-y-2.5 text-sm text-gray-600">
                  <div className="flex items-start gap-3">
                    <span className="w-6 h-6 rounded-full bg-sky-100 text-sky-600 flex items-center justify-center text-xs font-bold shrink-0">1</span>
                    <span>Нажмите кнопку ниже — откроется Telegram</span>
                  </div>
                  <div className="flex items-start gap-3">
                    <span className="w-6 h-6 rounded-full bg-sky-100 text-sky-600 flex items-center justify-center text-xs font-bold shrink-0">2</span>
                    <span>Нажмите <b>«Запустить»</b> в боте — вход подтвердится автоматически</span>
                  </div>
                </div>

                {tgError && (
                  <div className="text-sm text-red-600 bg-red-50 border border-red-100 p-3 rounded-xl">{tgError}</div>
                )}

                <button
                  type="button"
                  onClick={startTelegram}
                  disabled={tgStarting}
                  className="w-full bg-[#229ED9] hover:bg-[#1e8dc2] text-white py-3 rounded-xl font-semibold flex items-center justify-center gap-2 disabled:opacity-60 transition-colors"
                >
                  {tgStarting ? (
                    <Loader2 size={20} className="animate-spin" />
                  ) : (
                    <>
                      <Send size={18} />
                      Войти через Telegram
                    </>
                  )}
                </button>
              </>
            )}

            {tgWaiting && tg && (
              <>
                <div className="flex flex-col items-center text-center gap-3 py-1">
                  {tgDone ? (
                    <CheckCircle2 size={40} className="text-emerald-500" />
                  ) : (
                    <div className="relative">
                      <Smartphone size={40} className="text-[#229ED9]" />
                      <span className="absolute -inset-2 rounded-full border-2 border-[#229ED9]/30 border-t-[#229ED9] animate-spin" />
                    </div>
                  )}
                  <p className="font-semibold text-gray-800">
                    {tgDone ? "Вход подтверждён!" : "Ожидаем подтверждение в Telegram…"}
                  </p>
                  <p className="text-sm text-gray-500">
                    {tgDone
                      ? "Сейчас откроем планер"
                      : "Откройте бота, нажмите «Запустить» — эта страница обновится сама."}
                  </p>
                </div>

                {!tgDone && (
                  <a
                    href={tg.deep_link}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full bg-[#229ED9] hover:bg-[#1e8dc2] text-white py-3 rounded-xl font-semibold flex items-center justify-center gap-2 transition-colors"
                  >
                    <Send size={18} />
                    Открыть Telegram ещё раз
                  </a>
                )}

                {!tgDone && (
                  <button
                    type="button"
                    onClick={startTelegram}
                    className="w-full flex items-center justify-center gap-2 text-sm text-gray-500 hover:text-blue-600 py-1 transition-colors"
                  >
                    <RefreshCw size={14} />
                    Новая ссылка
                  </button>
                )}
              </>
            )}

            <div className="pt-1 border-t border-gray-100">
              <button
                type="button"
                onClick={() => switchMode("password")}
                className="w-full flex items-center justify-center gap-2 text-sm font-medium text-gray-600 hover:text-blue-600 py-1 transition-colors"
              >
                <LockKeyhole size={15} />
                Войти по логину и паролю
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={submitPassword} className="bg-white p-6 rounded-2xl shadow-xl shadow-gray-200/60 space-y-4 border border-gray-100">
            <div>
              <label className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Логин</label>
              <div className="relative mt-1.5">
                <AtSign size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                <input
                  type="text"
                  inputMode="text"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="Ваш логин"
                  value={login}
                  onChange={(e) => setLogin(e.target.value)}
                  className="w-full border border-gray-200 pl-10 pr-3 py-3 rounded-xl bg-gray-50 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40 focus:border-blue-500"
                  required
                />
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Пароль</label>
              <div className="relative mt-1.5">
                <LockKeyhole size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                <input
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  placeholder="Ваш пароль"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full border border-gray-200 pl-10 pr-10 py-3 rounded-xl bg-gray-50 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40 focus:border-blue-500"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                  aria-label={showPassword ? "Скрыть пароль" : "Показать пароль"}
                >
                  {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
            </div>

            {error && <div className="text-sm text-red-600 bg-red-50 border border-red-100 p-3 rounded-xl">{error}</div>}

            <button
              type="submit"
              disabled={loading}
              className="w-full bg-blue-600 text-white py-3 rounded-xl font-medium flex items-center justify-center gap-2 hover:bg-blue-700 disabled:opacity-60 transition-colors"
            >
              {loading ? (
                <span className="w-5 h-5 border-2 border-white/40 border-t-white rounded-full animate-spin" />
              ) : (
                <>
                  Войти
                  <ArrowRight size={18} />
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => switchMode("telegram")}
              className="w-full flex items-center justify-center gap-2 text-sm text-gray-500 hover:text-blue-600 py-1 border-t border-gray-100 pt-3 transition-colors"
            >
              <ArrowLeft size={15} />
              Вернуться ко входу через Telegram
            </button>
          </form>
        )}

        <Link href="/diagnostics" className="mt-6 block text-center text-xs text-gray-400 hover:text-gray-600">
          Диагностика системы →
        </Link>
      </div>
    </div>
  );
}
