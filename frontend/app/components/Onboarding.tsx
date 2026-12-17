"use client";

import { useMemo, useState } from "react";
import {
  ArrowLeft, ArrowRight, BarChart2, Bell, CalendarDays, Check, CheckCircle2,
  ChevronRight, Clock, LayoutGrid, MessageCircle, Plus, Settings, Sparkles,
  Target, Trash2, UserRound, X,
} from "lucide-react";
import { apiFetch } from "../lib/api";
import { useAuth } from "../providers/AuthProvider";

const PRESET_SUBJECTS = [
  { name: "Математика (профиль)", color: "#2563eb" },
  { name: "Русский язык", color: "#10b981" },
  { name: "Физика", color: "#8b5cf6" },
  { name: "Химия", color: "#f59e0b" },
  { name: "Биология", color: "#22c55e" },
  { name: "Информатика", color: "#0ea5e9" },
  { name: "История", color: "#f97316" },
  { name: "Обществознание", color: "#ec4899" },
  { name: "Английский язык", color: "#14b8a6" },
  { name: "Литература", color: "#a855f7" },
  { name: "География", color: "#84cc16" },
];

const TIMEZONES = [
  { value: "Europe/Kaliningrad", label: "Калининград (UTC+2)" },
  { value: "Europe/Moscow", label: "Москва (UTC+3)" },
  { value: "Europe/Samara", label: "Самара (UTC+4)" },
  { value: "Asia/Yekaterinburg", label: "Екатеринбург (UTC+5)" },
  { value: "Asia/Omsk", label: "Омск (UTC+6)" },
  { value: "Asia/Novosibirsk", label: "Новосибирск (UTC+7)" },
  { value: "Asia/Krasnoyarsk", label: "Красноярск (UTC+7)" },
  { value: "Asia/Irkutsk", label: "Иркутск (UTC+8)" },
  { value: "Asia/Yakutsk", label: "Якутск (UTC+9)" },
  { value: "Asia/Vladivostok", label: "Владивосток (UTC+10)" },
];

const CUSTOM_COLORS = ["#2563eb", "#10b981", "#f59e0b", "#ec4899", "#8b5cf6", "#0ea5e9", "#f97316", "#64748b"];

function guessedTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return TIMEZONES.some((t) => t.value === tz) ? tz : "Europe/Moscow";
  } catch {
    return "Europe/Moscow";
  }
}

export function Onboarding() {
  const { user, refreshUser } = useAuth();
  const [step, setStep] = useState(0);
  const [timezone, setTimezone] = useState(guessedTimezone);
  const [selected, setSelected] = useState<string[]>([]);
  const [customSubjects, setCustomSubjects] = useState<{ name: string; color: string }[]>([]);
  const [customName, setCustomName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const steps = useMemo(() => ["Экран", "Разделы", "Часовой пояс", "Предметы"], []);
  const allSubjects = [...PRESET_SUBJECTS, ...customSubjects];

  if (!user || user.onboarded !== false) return null;

  const toggleSubject = (name: string) => {
    setError(null);
    setSelected((prev) => (prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name]));
  };

  const addCustomSubject = () => {
    const name = customName.trim();
    if (!name) return;
    if (allSubjects.some((s) => s.name.toLowerCase() === name.toLowerCase())) {
      setCustomName("");
      if (!selected.includes(name)) toggleSubject(allSubjects.find((s) => s.name.toLowerCase() === name.toLowerCase())!.name);
      return;
    }
    const color = CUSTOM_COLORS[customSubjects.length % CUSTOM_COLORS.length];
    setCustomSubjects((prev) => [...prev, { name, color }]);
    setSelected((prev) => [...prev, name]);
    setCustomName("");
    setError(null);
  };

  const finish = async () => {
    if (selected.length === 0) {
      setError("Выберите хотя бы один предмет — потом его можно изменить в настройках.");
      setStep(3);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const subjects = allSubjects
        .filter((s) => selected.includes(s.name))
        .map((s) => ({ name: s.name, color: s.color }));
      const res = await apiFetch("/auth/onboarding/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timezone, subjects }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.detail || "Не удалось сохранить настройки");
      }
      await refreshUser();
    } catch (err: any) {
      setError(err?.message || "Нет связи с сервером. Попробуйте ещё раз.");
    } finally {
      setSaving(false);
    }
  };

  const next = () => {
    setError(null);
    if (step < 3) setStep(step + 1);
    else void finish();
  };

  return (
    <div className="fixed inset-0 z-[600] bg-slate-900/70 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4">
      <div className="w-full sm:max-w-2xl max-h-[94dvh] overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-white shadow-2xl">
        {/* Шапка */}
        <div className="sticky top-0 z-10 bg-white/95 backdrop-blur border-b px-5 sm:px-7 pt-5 pb-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-blue-600 bg-blue-50 px-2.5 py-1 rounded-full">
                <Sparkles size={13} /> Первый запуск
              </div>
              <h2 className="text-lg sm:text-2xl font-bold text-gray-900 mt-2">Давайте познакомимся с планером</h2>
              <p className="text-xs sm:text-sm text-gray-500 mt-0.5">
                {user.username || user.email ? `Привет, ${user.username || user.email}! ` : "Привет! "}
                Пара шагов — и всё будет настроено под вас.
              </p>
            </div>
            <div className="text-xs font-semibold text-gray-400 shrink-0 mt-1">{step + 1} / {steps.length}</div>
          </div>
          <div className="flex gap-1.5 mt-4">
            {steps.map((label, index) => (
              <button
                key={label}
                type="button"
                onClick={() => index <= step && setStep(index)}
                className={`h-1.5 flex-1 rounded-full transition-colors ${index <= step ? "bg-blue-600" : "bg-gray-200"}`}
                aria-label={`Шаг ${index + 1}: ${label}`}
              />
            ))}
          </div>
        </div>

        <div className="px-5 sm:px-7 py-5 sm:py-6">
          {step === 0 && (
            <div className="space-y-4">
              <h3 className="font-bold text-gray-800 text-base sm:text-lg">Главный экран — ваш план на неделю</h3>
              <div className="rounded-2xl border bg-gray-50 p-3 sm:p-4">
                <div className="bg-white rounded-2xl border shadow-sm p-3 sm:p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-bold text-gray-800 text-sm sm:text-base">Мой план</div>
                    <div className="flex items-center gap-1.5">
                      {[MessageCircle, LayoutGrid, Target, BarChart2, Settings].map((Icon, i) => (
                        <span key={i} className={`w-8 h-8 rounded-xl border flex items-center justify-center ${i === 0 ? "bg-blue-50 border-blue-200 text-blue-600" : "bg-white text-gray-500"}`}>
                          <Icon size={15} />
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2 bg-blue-50/60 border border-blue-100 rounded-xl px-3 py-2">
                    <span className="text-xs text-gray-600 flex items-center gap-1.5"><Clock size={14} className="text-blue-600" /> Переключайте недели стрелками</span>
                    <span className="text-[11px] font-semibold text-blue-700 bg-white px-2 py-1 rounded-lg border">Сегодня</span>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {["Пн", "Вт", "Ср"].map((day, i) => (
                      <div key={day} className={`rounded-xl border p-2 ${i === 0 ? "ring-2 ring-blue-500" : ""}`}>
                        <div className="text-[10px] text-gray-400 text-center">{day}</div>
                        <div className="h-12 rounded-lg mt-1.5 border-l-4 p-1.5" style={{ borderLeftColor: PRESET_SUBJECTS[i].color, background: `${PRESET_SUBJECTS[i].color}0d` }}>
                          <div className="h-2 w-10 rounded bg-gray-200" />
                          <div className="h-2 w-14 rounded bg-gray-100 mt-1.5" />
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-gray-500">
                    <span className="flex items-center gap-1"><CheckCircle2 size={13} className="text-emerald-500" /> Отмечайте выполненное</span>
                    <span className="flex items-center gap-1"><Trash2 size={13} className="text-red-400" /> Удаляйте лишнее</span>
                  </div>
                </div>
              </div>
              <div className="grid sm:grid-cols-2 gap-2.5 text-sm">
                <div className="flex gap-2.5 rounded-xl border p-3 bg-white">
                  <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0"><Plus size={17} /></div>
                  <div><div className="font-semibold text-gray-800">Добавить занятие</div><div className="text-xs text-gray-500 mt-0.5">Кнопка «+» на телефоне или «Запланировать» на компьютере. Выберите предмет, время и напоминания.</div></div>
                </div>
                <div className="flex gap-2.5 rounded-xl border p-3 bg-white">
                  <div className="w-8 h-8 rounded-lg bg-orange-50 text-orange-500 flex items-center justify-center shrink-0"><CalendarDays size={17} /></div>
                  <div><div className="font-semibold text-gray-800">Даты экзаменов</div><div className="text-xs text-gray-500 mt-0.5">Укажите даты ЕГЭ в настройках — в шапке появится счётчик дней до экзамена.</div></div>
                </div>
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="space-y-4">
              <h3 className="font-bold text-gray-800 text-base sm:text-lg">Что ещё есть в планере</h3>
              <div className="grid sm:grid-cols-2 gap-2.5">
                {[
                  { icon: MessageCircle, color: "bg-sky-50 text-sky-600", title: "Чат", text: "Личные и групповые чаты, фото, файлы и видеокружки. Ищите собеседников через поиск." },
                  { icon: LayoutGrid, color: "bg-violet-50 text-violet-600", title: "Доски", text: "Бесконечные совместные доски: рисуйте, вставляйте картинки, фигуры и текст." },
                  { icon: Target, color: "bg-rose-50 text-rose-600", title: "Трекер пробников", text: "Записывайте результаты пробных экзаменов и следите за прогрессом." },
                  { icon: BarChart2, color: "bg-emerald-50 text-emerald-600", title: "Статистика", text: "Сколько времени занимаетесь, streak и выполненные занятия." },
                  { icon: Settings, color: "bg-gray-100 text-gray-700", title: "Настройки", text: "Часовой пояс, предметы, Telegram, Push-уведомления и ссылка «Поделиться успехами»." },
                  { icon: Bell, color: "bg-amber-50 text-amber-600", title: "Уведомления", text: "Подключите Push в настройках — напоминания о занятиях и сообщениях в чате придут даже при закрытой вкладке." },
                ].map((item) => {
                  const Icon = item.icon;
                  return (
                    <div key={item.title} className="flex gap-3 rounded-2xl border p-3.5 hover:border-blue-200 transition-colors">
                      <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${item.color}`}><Icon size={20} /></div>
                      <div>
                        <div className="font-semibold text-gray-800 text-sm">{item.title}</div>
                        <div className="text-xs text-gray-500 mt-0.5 leading-relaxed">{item.text}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
              <p className="text-xs text-gray-400 flex items-center gap-1.5"><ChevronRight size={14} /> Кнопки разделов находятся вверху главного экрана, а на телефоне — в ряд под заголовком.</p>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0"><Clock size={22} /></div>
                <div>
                  <h3 className="font-bold text-gray-800 text-base sm:text-lg">Ваш часовой пояс</h3>
                  <p className="text-xs text-gray-500">Чтобы занятия и напоминания отображались в правильное время.</p>
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {TIMEZONES.map((tz) => {
                  const active = timezone === tz.value;
                  return (
                    <button
                      key={tz.value}
                      type="button"
                      onClick={() => setTimezone(tz.value)}
                      className={`rounded-xl border p-3 text-left text-xs sm:text-sm font-medium transition-all ${active ? "border-blue-600 bg-blue-50 text-blue-700 shadow-sm" : "border-gray-200 bg-white text-gray-600 hover:bg-gray-50"}`}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span>{tz.label}</span>
                        {active && <Check size={15} className="shrink-0" />}
                      </span>
                    </button>
                  );
                })}
              </div>
              <p className="text-[11px] text-gray-400">Мы определили его автоматически — поменять можно и позже в настройках.</p>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0"><UserRound size={22} /></div>
                <div>
                  <h3 className="font-bold text-gray-800 text-base sm:text-lg">Какие предметы вы сдаёте?</h3>
                  <p className="text-xs text-gray-500">Отметьте нужные — они появятся в расписании и трекере пробников.</p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {allSubjects.map((subject) => {
                  const active = selected.includes(subject.name);
                  return (
                    <button
                      key={subject.name}
                      type="button"
                      onClick={() => toggleSubject(subject.name)}
                      className={`inline-flex items-center gap-2 px-3 py-2 rounded-xl border text-xs sm:text-sm font-medium transition-all ${active ? "text-white shadow-sm" : "bg-white text-gray-700 hover:bg-gray-50"}`}
                      style={active ? { backgroundColor: subject.color, borderColor: subject.color } : { borderColor: "#e5e7eb" }}
                    >
                      <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: active ? "#fff" : subject.color }} />
                      {subject.name}
                      {active && <Check size={14} />}
                    </button>
                  );
                })}
              </div>
              <div className="flex gap-2 pt-1">
                <input
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCustomSubject(); } }}
                  placeholder="Свой предмет — введите и нажмите Enter"
                  className="flex-1 border rounded-xl px-3 py-2.5 text-sm bg-gray-50 outline-none focus:ring-2 focus:ring-blue-500/30"
                />
                <button type="button" onClick={addCustomSubject} disabled={!customName.trim()} className="px-3.5 py-2.5 rounded-xl bg-gray-900 text-white text-sm font-medium disabled:opacity-40">
                  Добавить
                </button>
              </div>
              <div className="text-xs text-gray-500">Выбрано: <span className="font-semibold text-gray-700">{selected.length}</span></div>
            </div>
          )}

          {error && (
            <div className="mt-4 text-sm text-red-600 bg-red-50 border border-red-100 rounded-xl px-3.5 py-2.5">{error}</div>
          )}
        </div>

        {/* Подвал */}
        <div className="sticky bottom-0 bg-white/95 backdrop-blur border-t px-5 sm:px-7 py-4 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setStep((s) => Math.max(0, s - 1))}
            disabled={step === 0 || saving}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border text-sm font-medium text-gray-600 disabled:opacity-0 hover:bg-gray-50"
          >
            <ArrowLeft size={16} /> Назад
          </button>
          <button
            type="button"
            onClick={next}
            disabled={saving}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold shadow-md shadow-blue-600/20 hover:bg-blue-700 disabled:opacity-60 transition-colors"
          >
            {saving ? (
              <><span className="w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin" /> Сохраняем…</>
            ) : step < 3 ? (
              <>Далее <ArrowRight size={16} /></>
            ) : (
              <>Начать пользоваться <Check size={16} /></>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
