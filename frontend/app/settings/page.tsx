"use client";
import { useState, useEffect } from "react";
import Link from "next/link";
import { Trash2, Send, CheckCircle2, KeyRound, Share2, Bell, ArrowLeft, CalendarDays, LayoutTemplate, UserRound, Loader2 } from "lucide-react";
import { apiFetch } from "../lib/api";
import { useAuth } from "../providers/AuthProvider";
import { useSiteSettings } from "../providers/SiteSettingsProvider";

const VAPID_PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || "";

function urlBase64ToUint8Array(base64String: string) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const arr = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) arr[i] = rawData.charCodeAt(i);
  return arr;
}

export default function SettingsPage() {
  const { user, logout } = useAuth();
  const { isHidden } = useSiteSettings();
  const [timezone, setTimezone] = useState("Europe/Moscow");
  const [telegramId, setTelegramId] = useState<number | null>(null);
  const [linkCode, setLinkCode] = useState("");
  const [subjects, setSubjects] = useState<any[]>([]);
  const [newSubjectName, setNewSubjectName] = useState("");
  const [shareLink, setShareLink] = useState("");
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [pushEnabled, setPushEnabled] = useState(false);
  const [examDates, setExamDates] = useState<Record<string, string>>({});
  const [profileLoading, setProfileLoading] = useState(true);

  const [toast, setToast] = useState<{ msg: string; type: "success" | "error" } | null>(null);
  const [confirmModal, setConfirmModal] = useState<{ title: string; msg: string; action: () => void } | null>(null);

  const showToast = (msg: string, type: "success" | "error" = "success") => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3000);
  };

  const loadPushState = async () => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
    try {
      // navigator.serviceWorker.ready может висеть вечно, если SW не поставился.
      const reg = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("sw timeout")), 1500)),
      ]);
      const sub = await reg.pushManager.getSubscription();
      setPushEnabled(!!sub);
    } catch {
      setPushEnabled(false);
    }
  };

  const fetchData = async () => {
    setProfileLoading(true);
    try {
      const [meRes, subRes] = await Promise.all([
        apiFetch("/auth/me"),
        apiFetch("/subjects/"),
      ]);
      if (meRes.ok) {
        const me = await meRes.json();
        setTimezone(me.timezone || "Europe/Moscow");
        setTelegramId(me.telegram_id || null);
        setExamDates(me.exam_dates || {});
        if (me.share_token) setShareLink(`${window.location.origin}/share/${me.share_token}`);
      }
      if (subRes.ok) setSubjects(await subRes.json());
    } catch {
      // профиль останется с дефолтными значениями
    } finally {
      setProfileLoading(false);
    }
    // Push проверяем отдельно и с таймаутом — он больше не блокирует страницу.
    loadPushState();
  };

  useEffect(() => { fetchData(); }, []);

  const handleSave = async () => {
    await apiFetch("/auth/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ timezone, exam_dates: examDates }),
    });
    showToast("Настройки сохранены");
  };

  const subscribePush = async () => {
    if (!VAPID_PUBLIC_KEY) return showToast("VAPID-ключ не настроен", "error");
    if (!("serviceWorker" in navigator)) return showToast("Браузер не поддерживает Push", "error");
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") return showToast("Вы запретили уведомления", "error");
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
      });
      const res = await apiFetch("/auth/push-subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(sub),
      });
      if (res.ok) {
        setPushEnabled(true);
        showToast("Push успешно подключен!");
      } else {
        showToast("Ошибка сервера", "error");
      }
    } catch (e: any) {
      showToast(e.message || "Ошибка подписки", "error");
    }
  };

  const unsubscribePush = async () => {
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) await sub.unsubscribe();
      setPushEnabled(false);
      showToast("Подписка сброшена.");
    } catch (e) {
      showToast("Ошибка", "error");
    }
  };

  const testPush = async () => {
    showToast("Отправка...");
    const res = await apiFetch("/auth/test-push", { method: "POST" });
    if (res.ok) showToast("Тест отправлен!");
    else showToast("Ошибка отправки", "error");
  };

  const handleShare = async () => {
    const res = await apiFetch("/auth/share-token", { method: "POST" });
    if (res.ok) {
      const data = await res.json();
      const url = `${window.location.origin}/share/${data.token}`;
      setShareLink(url);
      navigator.clipboard.writeText(url);
      showToast("Ссылка скопирована!");
    }
  };

  const handleDeleteShare = () => {
    setConfirmModal({
      title: "Удалить ссылку?",
      msg: "Ссылка «Поделиться успехами» перестанет работать. При необходимости можно будет создать новую.",
      action: async () => {
        const res = await apiFetch("/auth/share-token", { method: "DELETE" });
        if (res.ok) {
          setShareLink("");
          setConfirmModal(null);
          showToast("Ссылка удалена");
        } else {
          showToast("Не удалось удалить ссылку", "error");
        }
      },
    });
  };

  const handleLinkTelegram = async () => {
    if (!linkCode.trim()) return;
    const res = await apiFetch("/auth/link-telegram", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: linkCode.trim() }),
    });
    if (res.ok) { setLinkCode(""); fetchData(); showToast("Telegram привязан"); }
    else showToast("Неверный код", "error");
  };

  const handleChangePassword = async () => {
    if (newPassword.length < 6) return showToast("Пароль должен быть больше 5 символов", "error");
    const res = await apiFetch("/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ old_password: oldPassword, new_password: newPassword }),
    });
    if (res.ok) {
      showToast("Пароль изменен");
      setOldPassword(""); setNewPassword("");
    } else {
      showToast("Ошибка", "error");
    }
  };

  const handleUnlinkTelegram = () => {
    setConfirmModal({
      title: "Отвязать Telegram?",
      msg: "Уведомления не будут приходить.",
      action: async () => {
        await apiFetch("/auth/unlink-telegram", { method: "POST" });
        setConfirmModal(null); fetchData();
      },
    });
  };

  const handleAddSubject = async () => {
    if (!newSubjectName.trim()) return;
    const res = await apiFetch("/subjects/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: newSubjectName, color: "#6B7280" }),
    });
    if (res.ok) { setNewSubjectName(""); fetchData(); }
    else showToast("Уже есть", "error");
  };

  const handleDeleteSubject = (id: string) => {
    setConfirmModal({
      title: "Удалить предмет?",
      msg: "Задачи останутся, но потеряют цвет.",
      action: async () => {
        await apiFetch(`/subjects/${id}`, { method: "DELETE" });
        setConfirmModal(null); fetchData();
      },
    });
  };

  return (
    <div className="max-w-3xl mx-auto p-4 md:p-6 mt-4 md:mt-10 space-y-4 pb-20">
      <Link href="/" className="inline-flex items-center gap-2 text-blue-600 font-medium mb-2">
        <ArrowLeft size={20} /> На главный экран
      </Link>

      {toast && <div className={`fixed top-4 right-4 z-[200] px-5 py-3 rounded-xl shadow-lg text-white text-sm font-medium ${toast.type === "success" ? "bg-green-600" : "bg-red-600"}`}>{toast.msg}</div>}

      {confirmModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[200] p-4 backdrop-blur-sm">
          <div className="bg-white p-6 rounded-2xl w-full max-w-sm text-center shadow-2xl">
            <h3 className="text-lg font-bold mb-2">{confirmModal.title}</h3>
            <p className="text-gray-500 mb-6 text-sm">{confirmModal.msg}</p>
            <div className="flex justify-center gap-3">
              <button onClick={() => setConfirmModal(null)} className="px-4 py-2 border rounded-xl">Отмена</button>
              <button onClick={confirmModal.action} className="px-4 py-2 bg-red-600 text-white rounded-xl">Да</button>
            </div>
          </div>
        </div>
      )}

      <h1 className="text-2xl font-bold text-gray-800 mb-4">Настройки</h1>

      <div className="bg-white rounded-2xl shadow-sm border p-5 flex items-center gap-4">
        <div className="w-12 h-12 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center">
          <UserRound size={24} />
        </div>
        <div className="min-w-0">
          <p className="font-bold text-gray-800 truncate">{user?.username || user?.email || "Аккаунт"}</p>
          <p className="text-xs text-gray-500 truncate">
            {user?.username ? (user?.email ? `${user.email}` : "Вход по логину") : "Вход по email"}
          </p>
        </div>
        {profileLoading && <Loader2 size={18} className="ml-auto animate-spin text-gray-400" />}
      </div>

      {/* Шаблоны недели */}
      {!isHidden("templates") && (
        <div className="bg-white rounded-2xl shadow-sm border p-5">
          <h3 className="font-bold mb-2 flex items-center gap-2"><LayoutTemplate size={20} className="text-purple-600" /> Шаблон недели</h3>
          <p className="text-xs text-gray-500 mb-4">Составьте сетку занятий на неделю, и система продублирует её на 4 недели вперед.</p>
          <Link href="/templates" className="block text-center px-5 py-3 bg-purple-600 text-white rounded-xl font-medium hover:bg-purple-700 transition-colors">
            Открыть шаблон недели
          </Link>
        </div>
      )}

      {/* Даты экзаменов */}
      <div className="bg-white rounded-2xl shadow-sm border p-5">
        <h3 className="font-bold mb-2 flex items-center gap-2"><CalendarDays size={20} className="text-orange-500" /> Даты экзаменов</h3>
        <p className="text-xs text-gray-500 mb-3">Укажите дату ЕГЭ для каждого предмета, чтобы видеть счетчик в шапке.</p>
        <div className="space-y-2">
          {subjects.map(s => (
            <div key={s.id} className="flex items-center gap-2">
              <span className="flex-1 text-sm font-medium">{s.name}</span>
              <input
                type="date"
                value={examDates[s.name] || ""}
                onChange={(e) => setExamDates({ ...examDates, [s.name]: e.target.value })}
                className="border p-2 rounded-xl text-sm bg-gray-50"
              />
            </div>
          ))}
          {subjects.length === 0 && <p className="text-gray-500 text-sm">Добавьте предметы ниже.</p>}
        </div>
        <button onClick={handleSave} className="mt-3 px-4 py-2 bg-blue-600 text-white rounded-xl text-sm">Сохранить даты</button>
      </div>

      {/* Время и Часовой пояс */}
      <div className="bg-white rounded-2xl shadow-sm border p-5 space-y-4">
        <div>
          <label className="text-sm font-semibold text-gray-700">Часовой пояс</label>
          <select value={timezone} onChange={e => setTimezone(e.target.value)} className="w-full border p-3 rounded-xl bg-gray-50 text-sm font-medium mt-1">
            <option value="Europe/Kaliningrad">Калининград (UTC+2)</option>
            <option value="Europe/Moscow">Москва (UTC+3)</option>
            <option value="Europe/Samara">Самара (UTC+4)</option>
            <option value="Asia/Yekaterinburg">Екатеринбург (UTC+5)</option>
            <option value="Asia/Omsk">Омск (UTC+6)</option>
            <option value="Asia/Novosibirsk">Новосибирск (UTC+7)</option>
            <option value="Asia/Krasnoyarsk">Красноярск (UTC+7)</option>
            <option value="Asia/Irkutsk">Иркутск (UTC+8)</option>
            <option value="Asia/Yakutsk">Якутск (UTC+9)</option>
            <option value="Asia/Vladivostok">Владивосток (UTC+10)</option>
          </select>
        </div>
        <button onClick={handleSave} className="px-5 py-2.5 bg-gray-800 text-white rounded-xl text-sm font-medium hover:bg-gray-900">Сохранить</button>
      </div>

      {/* Push и Telegram */}
      <div className="bg-white rounded-2xl shadow-sm border p-5 space-y-5">
        <div>
          <h3 className="font-bold mb-2 flex items-center gap-2"><Bell size={20} className="text-blue-600" /> Push-уведомления</h3>
          {pushEnabled ? (
            <div className="space-y-3">
              <div className="flex gap-2">
                <span className="flex-1 bg-green-50 text-green-700 p-3 rounded-xl text-sm font-medium flex items-center gap-2"><CheckCircle2 size={18} /> Подключено</span>
                <button onClick={testPush} className="px-4 bg-blue-100 text-blue-700 rounded-xl text-sm">Тест</button>
              </div>
              <button onClick={unsubscribePush} className="text-xs text-red-500 hover:underline">Сбросить</button>
            </div>
          ) : (
            <button onClick={subscribePush} className="px-4 py-2.5 bg-blue-600 text-white rounded-xl text-sm font-medium">Подключить Push</button>
          )}
        </div>

        <div className="pt-4 border-t">
          <h3 className="font-bold mb-2 flex items-center gap-2"><Send size={20} className="text-blue-500" /> Telegram</h3>
          {telegramId ? (
            <div className="flex justify-between items-center bg-green-50 p-3 rounded-xl">
              <span className="text-sm text-green-800 font-medium flex items-center gap-2"><CheckCircle2 size={16} /> Привязан</span>
              <button onClick={handleUnlinkTelegram} className="text-xs text-red-600 hover:underline">Отвязать</button>
            </div>
          ) : (
            <div className="flex gap-2">
              <input
                value={linkCode}
                onChange={e => setLinkCode(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); handleLinkTelegram(); } }}
                placeholder="Код из бота"
                className="flex-1 border p-2.5 rounded-xl text-sm bg-gray-50"
              />
              <button onClick={handleLinkTelegram} className="px-4 py-2 bg-blue-600 text-white rounded-xl text-sm">ОК</button>
            </div>
          )}
        </div>
      </div>

      {/* Предметы */}
      <div className="bg-white rounded-2xl shadow-sm border p-5">
        <h3 className="font-bold mb-3">Ваши предметы</h3>
        <div className="space-y-2 mb-3">
          {subjects.map(s => (
            <div key={s.id} className="flex justify-between items-center p-2.5 border rounded-xl bg-gray-50 text-sm font-medium">
              <span>{s.name}</span>
              <button onClick={() => handleDeleteSubject(s.id)} className="text-red-400 hover:text-red-600 p-1"><Trash2 size={16} /></button>
            </div>
          ))}
        </div>
        <div className="flex gap-2">
          <input
            value={newSubjectName}
            onChange={e => setNewSubjectName(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); handleAddSubject(); } }}
            placeholder="Новый предмет"
            className="flex-1 border p-2.5 rounded-xl text-sm bg-gray-50"
          />
          <button onClick={handleAddSubject} className="px-4 py-2 bg-black text-white rounded-xl text-sm">Добавить</button>
        </div>
      </div>

      {/* Поделиться */}
      <div className="bg-white rounded-2xl shadow-sm border p-5">
        <h3 className="font-bold mb-2 flex items-center gap-2"><Share2 size={20} className="text-purple-500" /> Поделиться успехами</h3>
        {shareLink ? (
          <div className="space-y-2">
            <div className="flex gap-2">
              <input readOnly value={shareLink} className="flex-1 min-w-0 bg-gray-50 border p-3 rounded-xl text-xs text-gray-600" />
              <button onClick={() => { navigator.clipboard.writeText(shareLink); showToast("Скопировано"); }} className="px-4 py-2 bg-purple-100 text-purple-700 rounded-xl text-sm shrink-0">Копировать</button>
            </div>
            <button onClick={handleDeleteShare} className="inline-flex items-center gap-1.5 text-xs text-red-500 hover:text-red-600 font-medium">
              <Trash2 size={14} /> Удалить ссылку
            </button>
          </div>
        ) : (
          <button onClick={handleShare} className="px-5 py-2.5 bg-purple-600 text-white rounded-xl text-sm font-medium">Создать ссылку</button>
        )}
      </div>

      {/* Пароль и выход */}
      <div className="bg-white rounded-2xl shadow-sm border p-5 space-y-4">
        <h3 className="font-bold text-lg flex items-center gap-2"><KeyRound size={20} className="text-gray-600" /> Безопасность</h3>
        <div className="space-y-2">
          <input type="password" placeholder="Текущий пароль" value={oldPassword} onChange={e => setOldPassword(e.target.value)} className="w-full border p-3 rounded-xl text-sm bg-gray-50" />
          <input
            type="password"
            placeholder="Новый пароль"
            value={newPassword}
            onChange={e => setNewPassword(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); handleChangePassword(); } }}
            className="w-full border p-3 rounded-xl text-sm bg-gray-50"
          />
        </div>
        <button onClick={handleChangePassword} className="px-5 py-2.5 bg-gray-800 text-white rounded-xl text-sm font-medium">Изменить</button>

        <div className="pt-4 border-t flex justify-center">
          <button
            onClick={async () => {
              await logout();
              window.location.href = "/";
            }}
            className="text-red-600 text-sm font-medium hover:underline"
          >
            Выйти из аккаунта
          </button>
        </div>
      </div>
    </div>
  );
}
