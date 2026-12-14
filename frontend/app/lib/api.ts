"use client";

export const API_URL = (process.env.NEXT_PUBLIC_API_URL || "").replace(/\/$/, "");

const ACCESS_KEY = "access_token";
const REFRESH_KEY = "refresh_token";
const IMPERSONATION_KEY = "impersonation_token";

function hasWindow() {
  return typeof window !== "undefined";
}

export function getAccessToken(): string | null {
  if (!hasWindow()) return null;
  return sessionStorage.getItem(IMPERSONATION_KEY) || localStorage.getItem(ACCESS_KEY);
}

export function getRefreshToken(): string | null {
  if (!hasWindow()) return null;
  return localStorage.getItem(REFRESH_KEY);
}

export function getImpersonationToken(): string | null {
  if (!hasWindow()) return null;
  return sessionStorage.getItem(IMPERSONATION_KEY);
}

export function storeTokens(accessToken: string, refreshToken?: string | null) {
  if (!hasWindow()) return;
  localStorage.setItem(ACCESS_KEY, accessToken);
  if (refreshToken) localStorage.setItem(REFRESH_KEY, refreshToken);
}

export function clearTokens() {
  if (!hasWindow()) return;
  localStorage.removeItem(ACCESS_KEY);
  localStorage.removeItem(REFRESH_KEY);
  sessionStorage.removeItem(IMPERSONATION_KEY);
}

function notifyUnauthorized() {
  if (!hasWindow()) return;
  window.dispatchEvent(new Event("auth:unauthorized"));
}

let refreshPromise: Promise<string | null> | null = null;
let lastRefreshError: "auth" | "network" | null = null;

export function getLastRefreshError() {
  return lastRefreshError;
}

/** Обновляет access-токен. Одновременные вызовы объединяются в один запрос. */
export function refreshAccessToken(): Promise<string | null> {
  if (refreshPromise) return refreshPromise;

  refreshPromise = (async () => {
    const refreshToken = getRefreshToken();
    if (!refreshToken) return null;

    lastRefreshError = null;
    try {
      const res = await fetch(`${API_URL}/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
      if (res.status === 401 || res.status === 403) {
        lastRefreshError = "auth";
        clearTokens();
        notifyUnauthorized();
        return null;
      }
      if (!res.ok) {
        // 5xx / холодный старт: токены не трогаем, пользователь сможет повторить.
        lastRefreshError = "network";
        return null;
      }
      const data = await res.json();
      storeTokens(data.access_token, data.refresh_token);
      return data.access_token as string;
    } catch {
      lastRefreshError = "network";
      return null;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

type ApiOptions = RequestInit & { skipAuth?: boolean };

/**
 * Единая точка запросов к API:
 * - подставляет access-токен;
 * - при 401 один раз обновляет его и повторяет запрос;
 * - корректно работает в режиме имперсонации.
 */
export async function apiFetch(path: string, options: ApiOptions = {}): Promise<Response> {
  const url = /^https?:\/\//.test(path) ? path : `${API_URL}${path}`;
  const { skipAuth, ...init } = options;

  const send = (token: string | null) => {
    const headers = new Headers(init.headers || {});
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return fetch(url, { ...init, headers });
  };

  // Имперсонация: используем временный токен, но при его истечении
  // возвращаемся к обычной сессии администратора.
  const impersonation = getImpersonationToken();
  if (impersonation && !skipAuth) {
    const res = await send(impersonation);
    if (res.status !== 401) return res;
    if (hasWindow()) sessionStorage.removeItem(IMPERSONATION_KEY);
  }

  let token = skipAuth ? null : getAccessToken();
  let res = await send(token);

  if (res.status === 401 && !skipAuth) {
    const newToken = await refreshAccessToken();
    if (newToken) {
      token = sessionStorage.getItem(IMPERSONATION_KEY) || newToken;
      res = await send(token);
    }
  }

  return res;
}

export async function apiJson<T = any>(path: string, options: ApiOptions = {}): Promise<T> {
  const res = await apiFetch(path, options);
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let detail = text;
    try {
      const parsed = JSON.parse(text);
      detail = parsed.detail || text;
    } catch {}
    throw new Error(detail || `HTTP ${res.status}`);
  }
  return res.json();
}

export async function logoutSession() {
  const refreshToken = getRefreshToken();
  try {
    if (refreshToken) {
      await apiFetch("/auth/logout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
    }
  } catch {
    // даже если сервер недоступен — локально выходим
  } finally {
    clearTokens();
  }
}
