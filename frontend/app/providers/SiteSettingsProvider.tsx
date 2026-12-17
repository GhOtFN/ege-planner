"use client";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { API_URL } from "../lib/api";

type SiteSettingsValue = {
  hidden: string[];
  isHidden: (id: string) => boolean;
  setHidden: (ids: string[]) => void;
  refresh: () => Promise<void>;
};

const CACHE_KEY = "site_hidden_buttons_v1";

const SiteSettingsContext = createContext<SiteSettingsValue>({
  hidden: [],
  isHidden: () => false,
  setHidden: () => {},
  refresh: async () => {},
});

export const useSiteSettings = () => useContext(SiteSettingsContext);

export function SiteSettingsProvider({ children }: { children: React.ReactNode }) {
  const [hidden, setHiddenState] = useState<string[]>([]);

  const persist = useCallback((ids: string[]) => {
    setHiddenState(ids);
    if (typeof window !== "undefined") {
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify(ids));
      } catch {}
    }
  }, []);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`${API_URL}/public/site-buttons`, { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data?.hidden)) persist(data.hidden);
    } catch {
      // сеть недоступна — оставляем кэш/текущее состояние
    }
  }, [persist]);

  useEffect(() => {
    try {
      const cached = localStorage.getItem(CACHE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed)) setHiddenState(parsed);
      }
    } catch {}
    refresh();
  }, [refresh]);

  const isHidden = useCallback((id: string) => hidden.includes(id), [hidden]);

  return (
    <SiteSettingsContext.Provider value={{ hidden, isHidden, setHidden: persist, refresh }}>
      {children}
    </SiteSettingsContext.Provider>
  );
}
