"use client";
import { useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { format, startOfWeek, addDays, isSameDay } from "date-fns";
import { ru } from "date-fns/locale";
import { Plus, Settings, Trash2, CheckCircle2, Circle, BarChart2, StickyNote, AlertCircle, Target, MessageCircle, LayoutGrid, ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useAuth } from "../providers/AuthProvider";
import { AdminShield } from "./AdminShield";
import { motion, AnimatePresence } from "framer-motion";
import confetti from "canvas-confetti";
import { apiFetch } from "../lib/api";

const subjectsCacheKey = (userId?: string) => `calendar_subjects_cache_v1_${userId || "anon"}`;
const weekCacheKey = (weekStart: string, userId?: string) => `calendar_tasks_cache_v1_${userId || "anon"}_${weekStart}`;

type Subject = { id: string; name: string; color: string };
type Task = {
  id: string;
  title: string;
  start_at: string;
  duration_min: number;
  status: string;
  subject_id: string | null;
  notes?: string;
  is_deadline?: boolean;
  recurrence_rule?: string | null;
  reminder_offsets?: number[];
};

// Тип для объединенной задачи
type GroupedTask = Task & { end_time: string; ids: string[] };

const REMINDER_OPTIONS = [
  { v: 1440, l: "За день" },
  { v: 120, l: "За 2 ч" },
  { v: 30, l: "За 30 мин" },
  { v: 10, l: "За 10 мин" },
  { v: 1, l: "За 1 мин" },
];

export function Calendar() {
  const { user, setUser } = useAuth();
  const [currentDate, setCurrentDate] = useState(new Date());
  const [tasks, setTasks] = useState<Task[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [filterSubject, setFilterSubject] = useState<string | null>(null);
  const [mounted, setMounted] = useState(false);

  // Состояния модалки
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [newSubjectId, setNewSubjectId] = useState("");
  const [newDate, setNewDate] = useState(format(new Date(), "yyyy-MM-dd'T'HH:mm"));
  const [newDuration, setNewDuration] = useState(60);
  const [newNotes, setNewNotes] = useState("");
  const [isDeadline, setIsDeadline] = useState(false);
  const [reminderOffsets, setReminderOffsets] = useState<number[]>([30]);

  const [toast, setToast] = useState<{ msg: string; type: "success" | "error" } | null>(null);
  const [confirmDeleteIds, setConfirmDeleteIds] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(true);

  const weekKey = format(startOfWeek(currentDate, { weekStartsOn: 1 }), "yyyy-MM-dd");

  useEffect(() => { setMounted(true); }, []);

  const showToast = (msg: string, type: "success" | "error" = "success") => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3000);
  };

  const fetchData = async () => {
    const weekStart = startOfWeek(currentDate, { weekStartsOn: 1 });
    const from = weekStart.toISOString();
    const to = addDays(weekStart, 7).toISOString();
    try {
      // Один запрос вместо двух + только текущая неделя вместо всех задач.
      const res = await apiFetch(`/tasks/calendar?from_date=${encodeURIComponent(from)}&to_date=${encodeURIComponent(to)}`);
      if (!res.ok) return;
      const data = await res.json();
      setTasks(data.tasks || []);
      setSubjects(data.subjects || []);
      try {
        sessionStorage.setItem(weekCacheKey(weekKey, user?.id), JSON.stringify(data.tasks || []));
        sessionStorage.setItem(subjectsCacheKey(user?.id), JSON.stringify(data.subjects || []));
      } catch {}
    } catch {
      // сеть недоступна — остаёмся на кэше
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // Мгновенно показываем кэш прошлой загрузки, затем обновляем в фоне.
    try {
      const cachedSubjects = sessionStorage.getItem(subjectsCacheKey(user?.id));
      if (cachedSubjects) setSubjects(JSON.parse(cachedSubjects));
      const cachedTasks = sessionStorage.getItem(weekCacheKey(weekKey, user?.id));
      if (cachedTasks) {
        setTasks(JSON.parse(cachedTasks));
        setLoading(false);
      } else {
        setLoading(true);
      }
    } catch {}

    fetchData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [weekKey, user?.id]);

  const handleSaveTask = async (e: React.FormEvent) => {
    e.preventDefault();
    const method = editingTaskId ? "PUT" : "POST";
    const url = editingTaskId ? `/tasks/${editingTaskId}` : `/tasks/`;
    const payload = {
      title: subjects.find(s => s.id === newSubjectId)?.name || "Занятие",
      start_at: new Date(newDate).toISOString(),
      duration_min: newDuration,
      subject_id: newSubjectId,
      notes: newNotes,
      is_deadline: isDeadline,
      reminder_offsets: reminderOffsets,
    };
    const res = await apiFetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      setIsModalOpen(false);
      fetchData();
      showToast(editingTaskId ? "Задача обновлена" : "Занятие добавлено");
    } else {
      showToast("Ошибка при сохранении", "error");
    }
  };

  const toggleStatus = async (e: React.MouseEvent, groupedTask: GroupedTask) => {
    e.stopPropagation();
    const newStatus = groupedTask.status === "done" ? "planned" : "done";
    if (newStatus === "done") {
      confetti({ particleCount: 100, spread: 70, origin: { y: 0.6 }, colors: ["#3B82F6", "#10B981", "#F59E0B"] });
    }
    
    // Оптимистичное обновление всех задач в группе
    setTasks(tasks.map(t => groupedTask.ids.includes(t.id) ? { ...t, status: newStatus } : t));
    
    let lastStreak = undefined;
    
    for (const id of groupedTask.ids) {
      const res = await apiFetch(`/tasks/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus }),
      });
      if (res.ok && newStatus === "done") {
         const data = await res.json();
         if (data.streak) lastStreak = data.streak;
      }
    }
    
    if (lastStreak !== undefined && user && setUser) {
      setUser({ ...user, streak_days: lastStreak } as any);
    }
  };

  const handleDeleteTask = async () => {
    if (!confirmDeleteIds) return;
    for (const id of confirmDeleteIds) {
      await apiFetch(`/tasks/${id}`, { method: "DELETE" });
    }
    setConfirmDeleteIds(null);
    fetchData();
    showToast("Занятия удалены");
  };

  const openCreateModal = () => {
    setEditingTaskId(null);
    setNewSubjectId(subjects[0]?.id || "");
    setNewDate(format(new Date(), "yyyy-MM-dd'T'HH:mm"));
    setNewDuration(60);
    setNewNotes("");
    setIsDeadline(false);
    setReminderOffsets([30]);
    setIsModalOpen(true);
  };

  const openEditModal = (task: Task) => {
    setEditingTaskId(task.id);
    setNewSubjectId(task.subject_id || "");
    setNewDate(format(new Date(task.start_at), "yyyy-MM-dd'T'HH:mm"));
    setNewDuration(task.duration_min);
    setNewNotes(task.notes || "");
    setIsDeadline(!!task.is_deadline);
    // Восстанавливаем сохранённые напоминания, а не сбрасываем их на 30 минут.
    if (task.is_deadline) {
      setReminderOffsets([]);
    } else if (task.reminder_offsets && task.reminder_offsets.length > 0) {
      setReminderOffsets(task.reminder_offsets);
    } else {
      setReminderOffsets([30]);
    }
    setIsModalOpen(true);
  };

  const selectReminder = (value: number) => {
    // Повторное нажатие по выбранному варианту не снимает его.
    setReminderOffsets(prev => prev.includes(value) ? prev : [...prev, value]);
  };

  const removeReminder = (value: number) => {
    setReminderOffsets(prev => {
      if (prev.length <= 1) return prev; // хотя бы одно напоминание должно остаться
      return prev.filter(x => x !== value);
    });
  };

  const getSubjectColor = (id: string | null) => subjects.find(s => s.id === id)?.color || "#9CA3AF";
  const getSubjectName = (id: string | null) => subjects.find(s => s.id === id)?.name || "Занятие";

  // Группировка задач (склеиваем, если идут подряд)
  const groupTasks = (dayTasks: Task[]): GroupedTask[] => {
    const sorted = [...dayTasks].sort((a, b) => new Date(a.start_at).getTime() - new Date(b.start_at).getTime());
    const grouped: GroupedTask[] = [];

    for (const task of sorted) {
      if (task.is_deadline) {
        grouped.push({ ...task, end_time: task.start_at, ids: [task.id] });
        continue;
      }

      const start = new Date(task.start_at);
      const end = new Date(start.getTime() + task.duration_min * 60000);

      const last = grouped[grouped.length - 1];
      if (last && !last.is_deadline && last.subject_id === task.subject_id && last.status === task.status) {
        const lastEnd = new Date(last.end_time);
        // Склеиваем, если перерыв меньше 1 минуты
        if (Math.abs(start.getTime() - lastEnd.getTime()) <= 60000) {
          last.end_time = end.toISOString();
          last.duration_min += task.duration_min;
          last.ids.push(task.id);
          continue;
        }
      }

      grouped.push({ ...task, end_time: end.toISOString(), ids: [task.id] });
    }
    return grouped;
  };

  const renderDays = () => {
    const start = startOfWeek(currentDate, { weekStartsOn: 1 });
    const days = Array.from({ length: 7 }).map((_, i) => addDays(start, i));
    return (
      <div className="flex flex-col md:grid md:grid-cols-7 gap-3 mt-4">
        {days.map((day, i) => {
          const dayTasks = tasks
            .filter(t => isSameDay(new Date(t.start_at), day) && (!filterSubject || t.subject_id === filterSubject));
          
          const groupedTasks = groupTasks(dayTasks);
          const isToday = isSameDay(day, new Date());

          return (
            <div key={i} className={`bg-white border rounded-2xl p-2.5 md:p-2 min-h-0 md:min-h-[450px] shadow-sm flex flex-col ${isToday ? "ring-2 ring-blue-500 shadow-md" : ""}`}>
              
              <div className={`flex items-center justify-center gap-2 md:block text-center mb-2 pb-2 border-b ${isToday ? "text-blue-600 font-bold" : "text-gray-600"}`}>
                <div className="text-[11px] md:text-xs capitalize">{format(day, "EEEE", { locale: ru })}</div>
                <div className="text-lg md:text-2xl leading-none">{format(day, "d")}</div>
              </div>

              <div className="space-y-2 flex-1">
                {groupedTasks.map(t => (
                  <motion.div
                    key={t.id}
                    initial={{ scale: 0.95, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    onClick={() => openEditModal(t)}
                    className={`cursor-pointer text-sm bg-white border border-gray-100 border-l-4 p-2.5 rounded-xl shadow-sm relative group transition-all hover:shadow-md ${t.status === "done" ? "opacity-50 grayscale-[50%]" : ""}`}
                    style={{ borderLeftColor: getSubjectColor(t.subject_id) }}
                  >
                    <div className="font-medium flex justify-between items-start">
                      <span className={`flex items-center gap-1 ${t.status === "done" ? "line-through text-gray-500" : "text-gray-700"}`}>
                        {t.is_deadline ? <AlertCircle size={14} className="text-red-500" /> : null}
                        {format(new Date(t.start_at), "HH:mm")} 
                        {t.ids.length > 1 ? ` - ${format(new Date(t.end_time), "HH:mm")}` : ""}
                      </span>
                      <div className="flex gap-1 opacity-100 md:opacity-0 group-hover:opacity-100 transition-opacity">
                        <button onClick={(e) => toggleStatus(e, t)} className="text-gray-400 hover:text-green-500 bg-white rounded-full">
                          {t.status === "done" ? <CheckCircle2 size={18} className="text-green-500" /> : <Circle size={18} />}
                        </button>
                        <button onClick={(e) => { e.stopPropagation(); setConfirmDeleteIds(t.ids); }} className="text-gray-400 hover:text-red-500 bg-white rounded-full">
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </div>
                    <div className={`font-semibold truncate mt-1 text-xs md:text-sm ${t.status === "done" ? "text-gray-400 line-through" : "text-gray-800"}`}>
                      {getSubjectName(t.subject_id)}
                    </div>
                    <div className="flex justify-between items-center mt-1">
                      <div className="text-[11px] text-gray-400">{t.duration_min} мин</div>
                      {t.notes && <span title={t.notes}><StickyNote size={12} className="text-amber-400" /></span>}
                    </div>
                  </motion.div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div className="px-3 py-4 md:p-4 max-w-7xl mx-auto relative pb-24 md:pb-4">
      <AnimatePresence>
        {toast && (
          <motion.div
            initial={{ opacity: 0, y: -20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
            className={`fixed top-3 left-3 right-3 sm:left-auto sm:right-4 z-[200] px-5 py-3 rounded-xl shadow-lg text-white text-sm font-medium text-center sm:text-left ${toast.type === "success" ? "bg-green-600" : "bg-red-600"}`}
          >
            {toast.msg}
          </motion.div>
        )}
      </AnimatePresence>

      <div className="flex flex-col gap-3 md:flex-row md:justify-between md:items-center mb-4">
        <div className="flex items-center justify-between gap-2 min-w-0">
          <h1 className="text-xl md:text-2xl font-bold text-gray-800 truncate">Мой план</h1>
          <AdminShield role={user?.role} />
        </div>
        <div className="grid grid-cols-5 md:flex gap-1.5 md:gap-2 items-center">
          <Link href="/chat" className="p-2.5 flex items-center justify-center bg-white border rounded-xl text-gray-600 hover:bg-gray-50 shadow-sm transition-colors" title="Чат" aria-label="Чат">
            <MessageCircle size={20} />
          </Link>
          <Link href="/boards" className="p-2.5 flex items-center justify-center bg-white border rounded-xl text-gray-600 hover:bg-gray-50 shadow-sm transition-colors" title="Доски" aria-label="Доски">
            <LayoutGrid size={20} />
          </Link>
          <Link href="/exams" className="p-2.5 flex items-center justify-center bg-white border rounded-xl text-gray-600 hover:bg-gray-50 shadow-sm transition-colors" title="Трекер пробников" aria-label="Трекер пробников">
            <Target size={20} />
          </Link>
          <Link href="/stats" className="p-2.5 flex items-center justify-center bg-white border rounded-xl text-gray-600 hover:bg-gray-50 shadow-sm transition-colors" title="Статистика" aria-label="Статистика">
            <BarChart2 size={20} />
          </Link>
          <Link href="/settings" className="p-2.5 flex items-center justify-center bg-white border rounded-xl text-gray-600 hover:bg-gray-50 shadow-sm transition-colors" title="Настройки" aria-label="Настройки">
            <Settings size={20} />
          </Link>
          <button onClick={openCreateModal} className="hidden md:flex items-center gap-2 bg-black text-white px-5 py-2.5 rounded-xl hover:bg-gray-800 shadow-md transition-transform active:scale-95 font-medium">
            <Plus size={18} /> Запланировать
          </button>
        </div>
      </div>

      <div className="flex items-center gap-1.5 md:gap-2 mb-4 bg-white p-1.5 md:p-2 rounded-xl border w-full md:w-fit shadow-sm">
        <button onClick={() => setCurrentDate(addDays(currentDate, -7))} className="p-2 shrink-0 hover:bg-gray-100 rounded-lg text-gray-600" title="Предыдущая неделя" aria-label="Предыдущая неделя">
          <ChevronLeft size={18} />
        </button>
        <span className="font-semibold text-sm md:text-lg flex-1 min-w-0 text-center capitalize text-gray-800 leading-tight">{format(currentDate, "LLLL yyyy", { locale: ru })}</span>
        <button onClick={() => setCurrentDate(addDays(currentDate, 7))} className="p-2 shrink-0 hover:bg-gray-100 rounded-lg text-gray-600" title="Следующая неделя" aria-label="Следующая неделя">
          <ChevronRight size={18} />
        </button>
        <div className="w-px h-6 bg-gray-200 mx-0.5 md:mx-1 shrink-0"></div>
        <button onClick={() => setCurrentDate(new Date())} className="px-2.5 md:px-3 py-1.5 text-xs font-semibold text-blue-600 hover:bg-blue-50 rounded-lg transition-colors shrink-0 whitespace-nowrap">Сегодня</button>
      </div>

      <div className="flex gap-2 mb-5 overflow-x-auto pb-2 scrollbar-hide">
        <button onClick={() => setFilterSubject(null)} className={`px-4 py-1.5 rounded-full text-sm font-medium border whitespace-nowrap transition-colors ${!filterSubject ? "bg-gray-800 text-white border-gray-800 shadow-sm" : "bg-white text-gray-600 hover:bg-gray-50"}`}>
          Все предметы
        </button>
        {subjects.map(s => (
          <button
            key={s.id}
            onClick={() => setFilterSubject(s.id)}
            className={`px-4 py-1.5 rounded-full text-sm font-medium border whitespace-nowrap transition-colors ${filterSubject === s.id ? "text-white border-transparent shadow-sm" : "bg-white text-gray-600 hover:bg-gray-50"}`}
            style={{ backgroundColor: filterSubject === s.id ? s.color : "transparent", borderColor: s.color }}
          >
            {s.name}
          </button>
        ))}
      </div>

      {loading && tasks.length === 0 ? (
        <div className="flex flex-col md:grid md:grid-cols-7 gap-3 mt-4 animate-pulse">
          {Array.from({ length: 7 }).map((_, i) => (
            <div key={i} className="bg-white border rounded-2xl p-2.5 md:p-3 min-h-0 md:min-h-[450px]">
              <div className="h-3 w-14 bg-gray-100 rounded mx-auto mb-2" />
              <div className="h-6 w-8 bg-gray-100 rounded mx-auto mb-4" />
              <div className="space-y-2">
                <div className="h-16 bg-gray-50 rounded-xl" />
                <div className="h-16 bg-gray-50 rounded-xl" />
              </div>
            </div>
          ))}
        </div>
      ) : (
        renderDays()
      )}

      {mounted && createPortal(
        <button
          onClick={openCreateModal}
          className="md:hidden fixed bottom-5 right-4 bg-blue-600 text-white p-4 rounded-full shadow-xl shadow-blue-600/30 z-40 active:scale-95 transition-transform flex items-center justify-center" style={{ marginBottom: "env(safe-area-inset-bottom)" }}
        >
          <Plus size={28} />
        </button>,
        document.body
      )}

      {mounted && createPortal(
        <AnimatePresence>
          {confirmDeleteIds && (
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 bg-black/50 flex items-center justify-center z-[100] p-4 backdrop-blur-sm">
              <motion.div initial={{ scale: 0.9 }} animate={{ scale: 1 }} className="bg-white p-6 rounded-2xl w-full max-w-sm text-center shadow-2xl">
                <h3 className="text-lg font-bold mb-2">Удалить занятие?</h3>
                <p className="text-gray-500 mb-6 text-sm">{confirmDeleteIds.length > 1 ? "Будут удалены все объединенные занятия." : "Это действие нельзя отменить."}</p>
                <div className="flex justify-center gap-3">
                  <button onClick={() => setConfirmDeleteIds(null)} className="px-4 py-2 border rounded-xl hover:bg-gray-50 font-medium">Отмена</button>
                  <button onClick={handleDeleteTask} className="px-4 py-2 bg-red-600 text-white rounded-xl hover:bg-red-700 font-medium shadow-md">Удалить</button>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body
      )}

      {mounted && createPortal(
        <AnimatePresence>
          {isModalOpen && (
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 bg-black/60 flex items-center justify-center p-4 z-[100] backdrop-blur-sm overflow-y-auto">
              <motion.form
                initial={{ scale: 0.9, y: 20 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.9, y: 20 }}
                onSubmit={handleSaveTask}
                className="bg-white p-4 md:p-6 rounded-2xl w-full max-w-sm max-h-[92dvh] overflow-y-auto space-y-4 shadow-2xl my-auto"
              >
                <h2 className="text-xl font-bold text-gray-800">{editingTaskId ? "Редактировать" : "Новое занятие"}</h2>

                <div>
                  <label className="text-xs font-semibold text-gray-500 uppercase">Предмет</label>
                  <select value={newSubjectId} onChange={e => setNewSubjectId(e.target.value)} className="w-full border p-3 rounded-xl bg-gray-50 text-base md:text-sm font-medium mt-1">
                    {subjects.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </div>

                <div>
                  <label className="text-xs font-semibold text-gray-500 uppercase">Время и дата</label>
                  <input type="datetime-local" required value={newDate} onChange={e => setNewDate(e.target.value)} className="w-full border p-3 rounded-xl bg-gray-50 text-base md:text-sm mt-1" />
                </div>

                <div>
                  <label className="text-xs font-semibold text-gray-500 uppercase">Длительность (мин)</label>
                  <input type="number" required value={newDuration} onChange={e => setNewDuration(Number(e.target.value))} className="w-full border p-3 rounded-xl bg-gray-50 text-sm mt-1" placeholder="Например: 60" />
                </div>

                <div>
                  <label className="text-xs font-semibold text-gray-500 uppercase">Заметки</label>
                  <textarea value={newNotes} onChange={e => setNewNotes(e.target.value)} className="w-full border p-3 rounded-xl bg-gray-50 text-base md:text-sm h-20 mt-1 resize-none" placeholder="Например: решить №13-15" />
                </div>

                <div>
                  <label className="text-xs font-semibold text-gray-500 uppercase">Напоминания</label>
                  <div className="flex flex-wrap gap-2 mt-1">
                    {REMINDER_OPTIONS.map(o => {
                      const active = reminderOffsets.includes(o.v);
                      return (
                        <div
                          key={o.v}
                          className={`flex items-center rounded-xl border text-xs transition-colors ${active ? "bg-blue-600 text-white border-blue-600" : "bg-gray-50 text-gray-700 border-gray-200"} ${isDeadline ? "opacity-50" : ""}`}
                        >
                          <button
                            type="button"
                            disabled={isDeadline}
                            onClick={() => selectReminder(o.v)}
                            className="px-3 py-1.5 disabled:cursor-not-allowed"
                          >
                            {o.l}
                          </button>
                          {active && reminderOffsets.length > 1 && !isDeadline && (
                            <button
                              type="button"
                              aria-label={`Убрать напоминание ${o.l}`}
                              title="Убрать"
                              onClick={() => removeReminder(o.v)}
                              className="pl-1 pr-2 py-1.5 opacity-80 hover:opacity-100"
                            >
                              ×
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-col gap-2 pt-1">
                  <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
                    <input type="checkbox" checked={isDeadline} onChange={e => setIsDeadline(e.target.checked)} className="w-4 h-4 rounded text-red-600" />
                    Это дедлайн (без напоминания)
                  </label>
                </div>

                <div className="flex justify-end gap-2 pt-3">
                  <button type="button" onClick={() => setIsModalOpen(false)} className="px-4 py-2.5 text-gray-600 hover:bg-gray-100 rounded-xl font-medium transition-colors">Отмена</button>
                  <button type="submit" className="px-6 py-2.5 bg-blue-600 text-white rounded-xl shadow hover:bg-blue-700 font-medium transition-colors">Сохранить</button>
                </div>
              </motion.form>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body
      )}
    </div>
  );
}
