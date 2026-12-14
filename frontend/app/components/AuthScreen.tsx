"use client";
import { useState } from "react";
import Link from "next/link";
import { Eye, EyeOff, AtSign, LockKeyhole, ArrowRight, UserPlus, LogIn } from "lucide-react";
import { API_URL, storeTokens } from "../lib/api";

export function AuthScreen({ onSuccess }: { onSuccess: () => void }) {
  const [isRegister, setIsRegister] = useState(false);
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const identifier = login.trim();
    if (!identifier) {
      setError("Введите логин или email");
      return;
    }
    if (isRegister && password.length < 6) {
      setError("Пароль должен быть не короче 6 символов");
      return;
    }

    setLoading(true);
    const endpoint = isRegister ? `${API_URL}/auth/register` : `${API_URL}/auth/login`;
    try {
      const res = await fetch(endpoint, {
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

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-gradient-to-br from-blue-50 via-gray-50 to-purple-50 p-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-6">
          <div className="mx-auto w-14 h-14 rounded-2xl bg-blue-600 text-white flex items-center justify-center shadow-lg shadow-blue-600/20 mb-3">
            {isRegister ? <UserPlus size={26} /> : <LogIn size={26} />}
          </div>
          <h1 className="text-2xl font-bold text-gray-800">
            {isRegister ? "Создать аккаунт" : "С возвращением"}
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            {isRegister ? "Можно без почты — придумайте логин" : "Войдите по логину или email"}
          </p>
        </div>

        <form onSubmit={submit} className="bg-white p-6 rounded-2xl shadow-xl shadow-gray-200/60 space-y-4 border border-gray-100">
          <div>
            <label className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Логин или email</label>
            <div className="relative mt-1.5">
              <AtSign size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                type="text"
                inputMode="text"
                autoComplete="username"
                placeholder="например: ivan или ivan@mail.ru"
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
                autoComplete={isRegister ? "new-password" : "current-password"}
                placeholder="Минимум 6 символов"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full border border-gray-200 pl-10 pr-10 py-3 rounded-xl bg-gray-50 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40 focus:border-blue-500"
                required
                minLength={isRegister ? 6 : undefined}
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
                {isRegister ? "Зарегистрироваться" : "Войти"}
                <ArrowRight size={18} />
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => { setIsRegister(!isRegister); setError(null); }}
            className="text-sm text-gray-500 w-full hover:text-blue-600 transition-colors"
          >
            {isRegister ? "Уже есть аккаунт? Войти" : "Нет аккаунта? Зарегистрироваться"}
          </button>
        </form>

        <Link href="/diagnostics" className="mt-6 block text-center text-xs text-gray-400 hover:text-gray-600">
          Диагностика системы →
        </Link>
      </div>
    </div>
  );
}
