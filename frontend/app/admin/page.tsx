"use client";
import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "../providers/AuthProvider";
import { Shield, LogIn, ShieldAlert, ShieldCheck, Users, Activity, MessageCircle, MessagesSquare, Send, Bell, X, Globe2, MonitorSmartphone, KeyRound, Pencil, ArrowUp, ArrowDown, SlidersHorizontal, Eye, EyeOff, Loader2 } from "lucide-react";
import { apiFetch } from "../lib/api";
import { useSiteSettings } from "../providers/SiteSettingsProvider";


type LogSortKey = "created_at" | "actor" | "action" | "ip" | "device";
type ReqSortKey = "created_at" | "user" | "request" | "ip" | "device";
type SortState<K extends string> = { key: K; dir: "asc" | "desc" };

function logSortValue(log: any, key: LogSortKey): string | number {
  if (key === "created_at") return log.created_at ? Date.parse(log.created_at) : 0;
  if (key === "actor") return `${log.actor_email || ""} ${log.effective_email || ""}`.toLowerCase();
  if (key === "action") return `${log.action || ""} ${log.method || ""} ${log.path || ""} ${log.status_code || ""}`.toLowerCase();
  if (key === "ip") return `${log.ip_address || ""} ${log.country || ""} ${log.city || ""}`.toLowerCase();
  return `${log.browser || ""} ${log.os || ""} ${log.device_type || ""} ${log.device_name || ""}`.toLowerCase();
}

function reqSortValue(log: any, key: ReqSortKey): string | number {
  if (key === "created_at") return log.created_at ? Date.parse(log.created_at) : 0;
  if (key === "user") return String(log.user || "").toLowerCase();
  if (key === "request") return `${log.method || ""} ${log.path || ""} ${log.status_code || ""}`.toLowerCase();
  if (key === "ip") return `${log.ip_address || ""} ${log.country || ""} ${log.city || ""}`.toLowerCase();
  return `${log.browser || ""} ${log.os || ""} ${log.device_type || ""} ${log.device_name || ""}`.toLowerCase();
}

function SortTh({ label, active, dir, onClick }: { label: string; active: boolean; dir: "asc" | "desc"; onClick: () => void }) {
  return (
    <th className="p-3 md:p-4 font-medium text-gray-600 whitespace-nowrap">
      <button type="button" onClick={onClick} className={`inline-flex items-center gap-1 hover:text-blue-600 ${active ? "text-blue-600 font-semibold" : ""}`} title="Сортировать">
        {label}
        {active ? (dir === "asc" ? <ArrowUp size={13} /> : <ArrowDown size={13} />) : <span className="text-gray-300">↕</span>}
      </button>
    </th>
  );
}

export default function AdminPage() {
  const { user } = useAuth();
  const { setHidden: setSiteHidden } = useSiteSettings();
  const router = useRouter();
  const [tab, setTab] = useState<"users" | "logs" | "requests" | "platformChats" | "buttons" | "chat">("users");
  const [users, setUsers] = useState<any[]>([]);
  const [logs, setLogs] = useState<any[]>([]);
  const [requestLogs, setRequestLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [logSort, setLogSort] = useState<SortState<LogSortKey>>({ key: "created_at", dir: "desc" });
  const [reqSort, setReqSort] = useState<SortState<ReqSortKey>>({ key: "created_at", dir: "desc" });

  const toggleLogSort = (key: LogSortKey) => {
    setLogSort((prev) => (prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "created_at" ? "desc" : "asc" }));
  };
  const toggleReqSort = (key: ReqSortKey) => {
    setReqSort((prev) => (prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "created_at" ? "desc" : "asc" }));
  };

  const sortedLogs = [...logs].sort((a, b) => {
    const av = logSortValue(a, logSort.key);
    const bv = logSortValue(b, logSort.key);
    const cmp = typeof av === "number" && typeof bv === "number" ? av - bv : String(av).localeCompare(String(bv), "ru");
    return logSort.dir === "asc" ? cmp : -cmp;
  });

  const sortedRequestLogs = [...requestLogs].sort((a, b) => {
    const av = reqSortValue(a, reqSort.key);
    const bv = reqSortValue(b, reqSort.key);
    const cmp = typeof av === "number" && typeof bv === "number" ? av - bv : String(av).localeCompare(String(bv), "ru");
    return reqSort.dir === "asc" ? cmp : -cmp;
  });

  // Модалка действий
  const [actionModal, setActionModal] = useState<{ type: "impersonate" | "grant" | "revoke"; userId: string; email: string } | null>(null);
  const [password, setPassword] = useState("");
  const [actionLoading, setActionLoading] = useState(false);

  // Чат
  const [chatUser, setChatUser] = useState<any>(null);
  const [messages, setMessages] = useState<any[]>([]);
  const [pushTitle, setPushTitle] = useState("");
  const [pushBody, setPushBody] = useState("");
  const [tgText, setTgText] = useState("");
  const [sending, setSending] = useState(false);

  // Чаты платформы
  const [platformChats, setPlatformChats] = useState<any[]>([]);
  const [selectedPlatformChat, setSelectedPlatformChat] = useState<any>(null);
  const [platformMessages, setPlatformMessages] = useState<any[]>([]);
  const [platformKey, setPlatformKey] = useState("");

  // Кнопки сайта (только суперадмин)
  const [siteButtons, setSiteButtons] = useState<any[]>([]);
  const [siteButtonsLoading, setSiteButtonsLoading] = useState(false);
  const [siteSavingId, setSiteSavingId] = useState<string | null>(null);

  // Редактирование пользователя главным админом
  const [userEdit, setUserEdit] = useState<{ id: string; username: string } | null>(null);
  const [editUsername, setEditUsername] = useState("");
  const [editPassword, setEditPassword] = useState("");
  const [editLoading, setEditLoading] = useState(false);

  const [toast, setToast] = useState<{ msg: string; type: "success" | "error" } | null>(null);

  const showToast = (msg: string, type: "success" | "error" = "success") => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 4000);
  };

  const fetchData = async () => {
    const [usersRes, logsRes] = await Promise.all([
      apiFetch("/admin/users"),
      apiFetch("/admin/logs"),
    ]);
    if (usersRes.ok && logsRes.ok) {
      setUsers(await usersRes.json());
      setLogs(await logsRes.json());
    } else {
      showToast("Ошибка доступа", "error");
      router.push("/");
    }
    setLoading(false);
  };

  const fetchRequestLogs = async () => {
    const res = await apiFetch("/admin/request-logs");
    if (res.ok) setRequestLogs(await res.json());
  };

  const fetchPlatformChats = async () => {
    const res = await apiFetch("/admin/chats");
    if (res.ok) setPlatformChats(await res.json());
  };

  const fetchSiteButtons = async () => {
    setSiteButtonsLoading(true);
    const res = await apiFetch("/admin/site-buttons");
    if (res.ok) {
      const data = await res.json();
      setSiteButtons(data.buttons || []);
    } else {
      showToast("Нет доступа (только суперадмин)", "error");
    }
    setSiteButtonsLoading(false);
  };

  const toggleSiteButton = async (btn: any) => {
    if (siteSavingId) return;
    const nextHidden = siteButtons
      .filter((b) => (b.id === btn.id ? !b.hidden : b.hidden))
      .map((b) => b.id);
    setSiteSavingId(btn.id);
    const res = await apiFetch("/admin/site-buttons", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hidden: nextHidden }),
    });
    if (res.ok) {
      const data = await res.json();
      setSiteButtons(data.buttons || []);
      setSiteHidden(data.hidden || []);
      showToast(btn.hidden ? `Кнопка «${btn.label}» показана` : `Кнопка «${btn.label}» скрыта для всех`);
    } else {
      const err = await res.json().catch(() => ({}));
      showToast(err.detail || "Ошибка сохранения", "error");
    }
    setSiteSavingId(null);
  };

  const openPlatformChat = async (chat: any) => {
    setSelectedPlatformChat(chat);
    const res = await apiFetch(`/admin/chats/${chat.id}/messages`);
    if (res.ok) {
      const data = await res.json();
      setPlatformMessages(data.messages || []);
      setPlatformKey(data.encryption_key || "");
    }
  };

  const saveUserEdit = async () => {
    if (!userEdit) return;
    setEditLoading(true);
    const body: any = {};
    if (editUsername.trim() && editUsername.trim() !== userEdit.username) body.username = editUsername.trim();
    if (editPassword) body.password = editPassword;
    if (!body.username && !body.password) {
      showToast("Нет изменений", "error");
      setEditLoading(false);
      return;
    }
    const res = await apiFetch(`/admin/users/${userEdit.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) {
      showToast("Данные пользователя обновлены");
      setUserEdit(null);
      setEditPassword("");
      fetchData();
    } else {
      const data = await res.json().catch(() => ({}));
      showToast(data.detail || "Ошибка обновления", "error");
    }
    setEditLoading(false);
  };

  useEffect(() => { fetchData(); }, []);

  const loadChat = async (u: any) => {
    setChatUser(u);
    setTab("chat");
    const res = await apiFetch(`/admin/bot-messages/${u.id}`);
    if (res.ok) setMessages(await res.json());
  };

  const sendPush = async () => {
    if (!pushTitle || !pushBody) return showToast("Заполните заголовок и текст", "error");
    setSending(true);
    const res = await apiFetch(`/admin/send-push/${chatUser.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: pushTitle, body: pushBody }),
    });
    if (res.ok) {
      showToast("Push отправлен");
      setPushTitle(""); setPushBody("");
    } else {
      showToast("Ошибка отправки", "error");
    }
    setSending(false);
  };

  const sendTg = async () => {
    if (!tgText) return;
    setSending(true);
    const res = await apiFetch(`/admin/send-telegram/${chatUser.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: tgText }),
    });
    if (res.ok) {
      showToast("Сообщение отправлено");
      setTgText("");
      loadChat(chatUser);
    } else {
      showToast("Ошибка (TG не привязан?)", "error");
    }
    setSending(false);
  };

  const handleAction = async () => {
    if (!actionModal || !password) return;
    setActionLoading(true);
    let endpoint = "";
    if (actionModal.type === "impersonate") endpoint = `/admin/impersonate/${actionModal.userId}`;
    if (actionModal.type === "grant") endpoint = `/admin/grant-admin/${actionModal.userId}`;
    if (actionModal.type === "revoke") endpoint = `/admin/revoke-admin/${actionModal.userId}`;

    const res = await apiFetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });

    if (res.ok) {
      if (actionModal.type === "impersonate") {
        const data = await res.json();
        const originalToken = localStorage.getItem("access_token");
        if (originalToken) sessionStorage.setItem("original_admin_token", originalToken);
        sessionStorage.setItem("impersonation_token", data.access_token);
        showToast("Вход выполнен. Перенаправление...");
        setTimeout(() => { window.location.href = "/"; }, 1000);
      } else {
        showToast("Действие выполнено");
        setActionModal(null); setPassword(""); fetchData();
      }
    } else {
      const err = await res.json();
      showToast(err.detail || "Ошибка", "error");
    }
    setActionLoading(false);
  };

  if (loading && users.length === 0) return <div className="p-10 text-center">Загрузка...</div>;

  return (
    <div className="max-w-6xl mx-auto p-6 mt-10 relative">
      {toast && <div className={`fixed top-4 right-4 z-[100] px-6 py-3 rounded-lg shadow-lg text-white font-medium ${toast.type === "success" ? "bg-green-600" : "bg-red-600"}`}>{toast.msg}</div>}

      {actionModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[100] p-4">
          <div className="bg-white p-6 rounded-xl w-full max-w-sm shadow-xl">
            <h3 className="text-lg font-bold mb-2">
              {actionModal.type === "impersonate" ? "Войти как пользователь" : actionModal.type === "grant" ? "Выдать права админа" : "Забрать права админа"}
            </h3>
            <p className="text-sm text-gray-500 mb-4">{actionModal.email}</p>
            <input type="password" value={password} onChange={e => setPassword(e.target.value)} className="w-full border p-2 rounded-lg mb-4" placeholder="Ваш пароль" autoFocus />
            <div className="flex justify-end gap-2">
              <button onClick={() => { setActionModal(null); setPassword(""); }} className="px-4 py-2 border rounded-lg hover:bg-gray-50">Отмена</button>
              <button onClick={handleAction} disabled={actionLoading || !password} className="px-4 py-2 bg-blue-600 text-white rounded-lg disabled:opacity-50">Подтвердить</button>
            </div>
          </div>
        </div>
      )}

      {userEdit && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[100] p-4">
          <div className="bg-white p-6 rounded-xl w-full max-w-sm shadow-xl">
            <h3 className="text-lg font-bold mb-1">Изменить пользователя</h3>
            <p className="text-xs text-gray-500 mb-4">Главный администратор может изменить логин и пароль без входа в аккаунт.</p>
            <label className="text-xs font-semibold text-gray-500 uppercase">Логин</label>
            <input value={editUsername} onChange={e => setEditUsername(e.target.value)} className="w-full border p-2 rounded-lg mb-3 mt-1" placeholder="Новый логин" autoFocus />
            <label className="text-xs font-semibold text-gray-500 uppercase">Новый пароль</label>
            <input type="password" value={editPassword} onChange={e => setEditPassword(e.target.value)} className="w-full border p-2 rounded-lg mb-4 mt-1" placeholder="Оставьте пустым, чтобы не менять" />
            <div className="flex justify-end gap-2">
              <button onClick={() => { setUserEdit(null); setEditPassword(""); }} className="px-4 py-2 border rounded-lg hover:bg-gray-50">Отмена</button>
              <button onClick={saveUserEdit} disabled={editLoading} className="px-4 py-2 bg-blue-600 text-white rounded-lg disabled:opacity-50">Сохранить</button>
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-wrap justify-between items-center gap-2 mb-4 md:mb-6">
        <h1 className="text-xl md:text-2xl font-bold flex items-center gap-2"><Shield /> Админ-панель</h1>
        <button onClick={() => window.location.href = "/"} className="text-sm md:text-base text-blue-600 hover:underline whitespace-nowrap">← На главную</button>
      </div>

      {/* Табы */}
      <div className="flex gap-2 md:gap-4 mb-4 md:mb-6 border-b overflow-x-auto scrollbar-hide">
        <button onClick={() => setTab("users")} className={`pb-2 px-2 flex items-center gap-2 font-medium ${tab === "users" ? "border-b-2 border-blue-600 text-blue-600" : "text-gray-500"}`}>
          <Users size={18} /> Пользователи
        </button>
        <button onClick={() => setTab("logs")} className={`pb-2 px-2 flex items-center gap-2 font-medium ${tab === "logs" ? "border-b-2 border-blue-600 text-blue-600" : "text-gray-500"}`}>
          <Activity size={18} /> Журнал действий
        </button>
        <button
          onClick={() => { setTab("requests"); fetchRequestLogs(); }}
          className={`pb-2 px-2 flex items-center gap-2 font-medium ${tab === "requests" ? "border-b-2 border-blue-600 text-blue-600" : "text-gray-500"}`}
        >
          <Globe2 size={18} /> HTTP-запросы
        </button>
        <button
          onClick={() => { setTab("platformChats"); fetchPlatformChats(); }}
          className={`pb-2 px-2 flex items-center gap-2 font-medium ${tab === "platformChats" ? "border-b-2 border-blue-600 text-blue-600" : "text-gray-500"}`}
        >
          <MessagesSquare size={18} /> Чаты платформы
        </button>
        {user?.role === "superadmin" && (
          <button
            onClick={() => { setTab("buttons"); fetchSiteButtons(); }}
            className={`pb-2 px-2 flex items-center gap-2 font-medium whitespace-nowrap ${tab === "buttons" ? "border-b-2 border-blue-600 text-blue-600" : "text-gray-500"}`}
          >
            <SlidersHorizontal size={18} /> Кнопки сайта
          </button>
        )}
        {chatUser && (
          <button onClick={() => setTab("chat")} className={`pb-2 px-2 flex items-center gap-2 font-medium ${tab === "chat" ? "border-b-2 border-blue-600 text-blue-600" : "text-gray-500"}`}>
            <MessageCircle size={18} /> Чат: {chatUser.username || chatUser.email}
          </button>
        )}
      </div>

      {tab === "users" && (
        <div className="bg-white rounded-xl shadow overflow-x-auto">
          <table className="w-full text-left min-w-[560px]">
            <thead className="bg-gray-50 border-b">
              <tr>
                <th className="p-4 font-medium text-gray-600">Пользователь</th>
                <th className="p-4 font-medium text-gray-600">Роль</th>
                <th className="p-4 font-medium text-gray-600">Действия</th>
              </tr>
            </thead>
            <tbody>
              {users.map(u => (
                <tr key={u.id} className="border-b last:border-0 hover:bg-gray-50">
                  <td className="p-4">
                    <div className="font-medium text-gray-800">{u.username || u.email}</div>
                    {u.username && u.email && <div className="text-xs text-gray-400">{u.email}</div>}
                  </td>
                  <td className="p-4">
                    <span className={`px-2 py-1 rounded text-xs font-semibold ${u.role === "superadmin" ? "bg-purple-100 text-purple-700" : u.role === "admin" ? "bg-blue-100 text-blue-700" : "bg-gray-100 text-gray-600"}`}>
                      {u.role}
                    </span>
                  </td>
                  <td className="p-4 flex gap-2 flex-wrap">
                    <button onClick={() => loadChat(u)} className="flex items-center gap-1 text-sm bg-purple-50 px-3 py-1 rounded hover:bg-purple-100 text-purple-700">
                      <MessageCircle size={14} /> Чат
                    </button>
                    {user?.role === "superadmin" && (
                      <button
                        onClick={() => { setUserEdit({ id: u.id, username: u.username || "" }); setEditUsername(u.username || ""); setEditPassword(""); }}
                        className="flex items-center gap-1 text-sm bg-amber-50 px-3 py-1 rounded hover:bg-amber-100 text-amber-700"
                      >
                        <Pencil size={14} /> Изменить
                      </button>
                    )}
                    {u.id !== user?.id && (
                      <button onClick={() => setActionModal({ type: "impersonate", userId: u.id, email: u.username || u.email })} className="flex items-center gap-1 text-sm bg-gray-100 px-3 py-1 rounded hover:bg-gray-200 text-gray-700">
                        <LogIn size={14} /> Войти
                      </button>
                    )}
                    {user?.role === "superadmin" && u.role === "user" && (
                      <button onClick={() => setActionModal({ type: "grant", userId: u.id, email: u.username || u.email })} className="flex items-center gap-1 text-sm bg-blue-50 px-3 py-1 rounded text-blue-700 hover:bg-blue-100">
                        <ShieldCheck size={14} /> Дать админа
                      </button>
                    )}
                    {user?.role === "superadmin" && u.role === "admin" && (
                      <button onClick={() => setActionModal({ type: "revoke", userId: u.id, email: u.username || u.email })} className="flex items-center gap-1 text-sm bg-red-50 px-3 py-1 rounded text-red-700 hover:bg-red-100">
                        <ShieldAlert size={14} /> Забрать админа
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === "logs" && (
        <div className="bg-white rounded-xl shadow overflow-x-auto">
          <div className="px-3 md:px-4 py-2 text-[11px] text-gray-400 border-b bg-gray-50/50 whitespace-nowrap">Нажмите на заголовок столбца, чтобы отсортировать журнал. Записей: {logs.length}</div>
          <table className="w-full text-left text-sm min-w-[820px]">
            <thead className="bg-gray-50 border-b">
              <tr>
                <SortTh label="Время" active={logSort.key === "created_at"} dir={logSort.dir} onClick={() => toggleLogSort("created_at")} />
                <SortTh label="Кто" active={logSort.key === "actor"} dir={logSort.dir} onClick={() => toggleLogSort("actor")} />
                <SortTh label="Действие" active={logSort.key === "action"} dir={logSort.dir} onClick={() => toggleLogSort("action")} />
                <SortTh label="IP и гео" active={logSort.key === "ip"} dir={logSort.dir} onClick={() => toggleLogSort("ip")} />
                <SortTh label="Устройство" active={logSort.key === "device"} dir={logSort.dir} onClick={() => toggleLogSort("device")} />
              </tr>
            </thead>
            <tbody>
              {sortedLogs.length === 0 && (
                <tr><td colSpan={5} className="p-8 text-center text-gray-400">Записей пока нет</td></tr>
              )}
              {sortedLogs.map(log => (
                <tr key={log.id} className="border-b last:border-0 hover:bg-gray-50">
                  <td className="p-4 whitespace-nowrap">{new Date(log.created_at).toLocaleString("ru-RU")}</td>
                  <td className="p-4">
                    {log.is_impersonation ? (
                      <div className="flex flex-col">
                        <span className="text-amber-600 font-semibold">Админ: {log.actor_email}</span>
                        <span className="text-gray-500">как: {log.effective_email}</span>
                      </div>
                    ) : (
                      <span className="font-medium text-gray-800">{log.actor_email}</span>
                    )}
                  </td>
                  <td className="p-4">
                    <span className="px-2 py-1 rounded text-xs font-semibold bg-gray-100 text-gray-800">{log.action}</span>
                    {log.path && (
                      <div className="text-[11px] text-gray-400 mt-1">
                        {log.method} {log.path}{log.status_code ? ` · ${log.status_code}` : ""}
                      </div>
                    )}
                  </td>
                  <td className="p-4 text-xs text-gray-500">
                    <div className="font-mono">{log.ip_address || "—"}</div>
                    <div className="text-gray-400">{[log.country, log.city].filter(Boolean).join(", ") || "—"}</div>
                  </td>
                  <td className="p-4 text-xs text-gray-500">
                    <div className="flex items-center gap-1">
                      <MonitorSmartphone size={14} className="text-gray-400" />
                      {[log.browser, log.os].filter(Boolean).join(" / ") || log.device_type || "—"}
                    </div>
                    {log.device_name && <div className="text-gray-400 max-w-[180px] truncate">{log.device_name}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === "requests" && (
        <div className="bg-white rounded-xl shadow overflow-x-auto">
          <div className="px-3 md:px-4 py-2 text-[11px] text-gray-400 border-b bg-gray-50/50 whitespace-nowrap">Нажмите на заголовок столбца, чтобы отсортировать запросы. Записей: {requestLogs.length}</div>
          <table className="w-full text-left text-sm min-w-[900px]">
            <thead className="bg-gray-50 border-b">
              <tr>
                <SortTh label="Время" active={reqSort.key === "created_at"} dir={reqSort.dir} onClick={() => toggleReqSort("created_at")} />
                <SortTh label="Кто" active={reqSort.key === "user"} dir={reqSort.dir} onClick={() => toggleReqSort("user")} />
                <SortTh label="Запрос" active={reqSort.key === "request"} dir={reqSort.dir} onClick={() => toggleReqSort("request")} />
                <SortTh label="IP и гео" active={reqSort.key === "ip"} dir={reqSort.dir} onClick={() => toggleReqSort("ip")} />
                <SortTh label="Устройство" active={reqSort.key === "device"} dir={reqSort.dir} onClick={() => toggleReqSort("device")} />
              </tr>
            </thead>
            <tbody>
              {sortedRequestLogs.length === 0 && (
                <tr><td colSpan={5} className="p-8 text-center text-gray-400">Записей пока нет</td></tr>
              )}
              {sortedRequestLogs.map(log => (
                <tr key={log.id} className="border-b last:border-0 hover:bg-gray-50">
                  <td className="p-4 whitespace-nowrap text-xs text-gray-500">{new Date(log.created_at).toLocaleString("ru-RU")}</td>
                  <td className="p-4 text-xs font-medium text-gray-700">{log.user}</td>
                  <td className="p-4">
                    <div className="flex items-center gap-2">
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${log.status_code >= 400 ? "bg-red-50 text-red-600" : "bg-green-50 text-green-700"}`}>{log.status_code}</span>
                      <span className="font-mono text-xs text-gray-700">{log.method} {log.path}</span>
                    </div>
                    <div className="text-[11px] text-gray-400 mt-0.5">{log.duration_ms} ms{log.is_impersonation ? " · имперсонация" : ""}</div>
                  </td>
                  <td className="p-4 text-xs text-gray-500">
                    <div className="font-mono">{log.ip_address || "—"}</div>
                    <div className="text-gray-400">{[log.country, log.city].filter(Boolean).join(", ") || "—"}</div>
                  </td>
                  <td className="p-4 text-xs text-gray-500">
                    <div>{[log.browser, log.os].filter(Boolean).join(" / ") || log.device_type || "—"}</div>
                    {log.device_name && <div className="text-gray-400 max-w-[200px] truncate">{log.device_name}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === "platformChats" && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-white rounded-xl shadow overflow-hidden md:col-span-1">
            <div className="p-4 border-b font-bold flex items-center gap-2"><MessagesSquare size={18} /> Все чаты</div>
            <div className="max-h-[600px] overflow-y-auto">
              {platformChats.length === 0 && <div className="p-6 text-center text-sm text-gray-400">Чатов пока нет</div>}
              {platformChats.map((chat) => (
                <button
                  key={chat.id}
                  onClick={() => openPlatformChat(chat)}
                  className={`w-full text-left p-3 border-b last:border-0 hover:bg-gray-50 ${selectedPlatformChat?.id === chat.id ? "bg-blue-50" : ""}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-sm text-gray-800 truncate">{chat.title}</span>
                    <span className="text-[10px] text-gray-400 shrink-0">{chat.message_count} сообщ.</span>
                  </div>
                  <div className="text-[11px] text-gray-400 truncate mt-0.5">
                    {chat.members?.map((m: any) => m.username || m.email).filter(Boolean).join(", ")}
                  </div>
                </button>
              ))}
            </div>
          </div>

          <div className="bg-white rounded-xl shadow p-4 md:col-span-2">
            {selectedPlatformChat ? (
              <>
                <div className="flex items-center justify-between mb-2 gap-2">
                  <h3 className="font-bold text-gray-800">{selectedPlatformChat.title}</h3>
                  <span className="text-xs text-gray-400">{selectedPlatformChat.type === "group" ? "группа" : "личный"}</span>
                </div>
                <div className="mb-3 rounded-xl bg-amber-50 border border-amber-200 p-2 text-xs text-amber-800 flex items-start gap-2">
                  <KeyRound size={14} className="mt-0.5 shrink-0" />
                  <div className="min-w-0">
                    <div className="font-semibold">Ключ шифрования чата</div>
                    <div className="font-mono break-all">{platformKey || "—"}</div>
                  </div>
                </div>
                <div className="max-h-[480px] overflow-y-auto space-y-2 pr-1">
                  {platformMessages.length === 0 && <div className="text-sm text-gray-400 text-center py-8">Сообщений нет</div>}
                  {platformMessages.map((message) => (
                    <div key={message.id} className="border rounded-xl p-3">
                      <div className="text-xs text-gray-500 flex items-center justify-between gap-2">
                        <span className="font-medium text-gray-700">{message.sender?.username || message.sender?.email || message.sender?.id}</span>
                        <span>{message.created_at ? new Date(message.created_at).toLocaleString("ru-RU") : ""}</span>
                      </div>
                      {message.content && <div className="text-sm text-gray-800 whitespace-pre-wrap mt-1">{message.content}</div>}
                      {message.attachments?.map((att: any) => (
                        <a key={att.id} href={`${process.env.NEXT_PUBLIC_API_URL || ""}${att.url}`} target="_blank" rel="noreferrer" className="text-xs text-blue-600 underline block mt-1">
                          {att.kind === "video_note" ? "🎥 Видеокружок" : `📎 ${att.name}`}
                        </a>
                      ))}
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <div className="text-sm text-gray-400 text-center py-16">Выберите чат слева, чтобы увидеть сообщения и ключ</div>
            )}
          </div>
        </div>
      )}

      {tab === "buttons" && user?.role === "superadmin" && (
        <div className="bg-white rounded-xl shadow p-4 md:p-5">
          <div className="flex items-start gap-3 mb-4">
            <div className="w-10 h-10 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center shrink-0">
              <SlidersHorizontal size={20} />
            </div>
            <div>
              <h2 className="font-bold text-gray-800">Кнопки сайта</h2>
              <p className="text-xs text-gray-500 mt-0.5">
                Скрывайте и возвращайте кнопки на главном экране и в настройках для всех пользователей. Изменения применяются сразу. Доступно только суперадмину.
              </p>
            </div>
          </div>

          {siteButtonsLoading ? (
            <div className="py-10 flex items-center justify-center text-gray-400 gap-2"><Loader2 size={18} className="animate-spin" /> Загрузка...</div>
          ) : (
            <div className="divide-y">
              {siteButtons.map((btn) => (
                <div key={btn.id} className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-medium text-gray-800 flex items-center gap-2">
                      {btn.label}
                      {btn.hidden && (
                        <span className="text-[10px] uppercase font-bold px-1.5 py-0.5 rounded bg-red-50 text-red-600">скрыта</span>
                      )}
                    </div>
                    <div className="text-xs text-gray-500 mt-0.5">{btn.description}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => toggleSiteButton(btn)}
                    disabled={siteSavingId === btn.id}
                    title={btn.hidden ? "Показать кнопку" : "Скрыть кнопку"}
                    aria-label={btn.hidden ? "Показать кнопку" : "Скрыть кнопку"}
                    className={`relative inline-flex items-center gap-2 px-3 py-2 rounded-xl text-sm font-medium transition-colors shrink-0 disabled:opacity-50 ${btn.hidden ? "bg-gray-100 text-gray-600 hover:bg-gray-200" : "bg-emerald-50 text-emerald-700 hover:bg-emerald-100"}`}
                  >
                    {siteSavingId === btn.id ? (
                      <Loader2 size={16} className="animate-spin" />
                    ) : btn.hidden ? (
                      <EyeOff size={16} />
                    ) : (
                      <Eye size={16} />
                    )}
                    {btn.hidden ? "Показать" : "Скрыть"}
                  </button>
                </div>
              ))}
              {siteButtons.length === 0 && (
                <div className="py-8 text-center text-sm text-gray-400">Список кнопок пуст</div>
              )}
            </div>
          )}
        </div>
      )}

      {tab === "chat" && chatUser && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* История сообщений */}
          <div className="bg-white rounded-xl shadow p-4 h-[600px] flex flex-col">
            <h3 className="font-bold mb-3 flex items-center gap-2">
              История переписки
              <button onClick={() => setChatUser(null)} className="ml-auto text-gray-400 hover:text-gray-600"><X size={16}/></button>
            </h3>
            <div className="flex-1 overflow-y-auto space-y-2 pr-2">
              {messages.length === 0 && <p className="text-gray-400 text-sm text-center mt-10">Сообщений пока нет</p>}
              {messages.map(m => (
                <div key={m.id} className={`p-3 rounded-xl text-sm max-w-[85%] ${m.direction === "in" ? "bg-gray-100 mr-auto" : "bg-blue-50 ml-auto"}`}>
                  <div className="text-xs text-gray-500 mb-1">{m.direction === "in" ? "Пользователь" : "Бот"} · {new Date(m.created_at).toLocaleString("ru-RU")}</div>
                  <div className="whitespace-pre-wrap">{m.text}</div>
                </div>
              ))}
            </div>
          </div>

          {/* Формы отправки */}
          <div className="space-y-4">
            <div className="bg-white rounded-xl shadow p-4">
              <h3 className="font-bold mb-2 flex items-center gap-2"><Send size={18} className="text-blue-500"/> Написать в Telegram</h3>
              <textarea value={tgText} onChange={e => setTgText(e.target.value)} placeholder="Текст сообщения пользователю..." className="w-full border p-2 rounded-lg text-sm h-20 resize-none" />
              <button onClick={sendTg} disabled={sending || !tgText} className="mt-2 w-full py-2 bg-blue-600 text-white rounded-lg text-sm font-medium disabled:opacity-50">Отправить в Telegram</button>
            </div>

            <div className="bg-white rounded-xl shadow p-4">
              <h3 className="font-bold mb-2 flex items-center gap-2"><Bell size={18} className="text-orange-500"/> Отправить Push</h3>
              <input value={pushTitle} onChange={e => setPushTitle(e.target.value)} placeholder="Заголовок" className="w-full border p-2 rounded-lg text-sm mb-2" />
              <textarea value={pushBody} onChange={e => setPushBody(e.target.value)} placeholder="Текст уведомления..." className="w-full border p-2 rounded-lg text-sm h-20 resize-none" />
              <button onClick={sendPush} disabled={sending || !pushTitle || !pushBody} className="mt-2 w-full py-2 bg-orange-500 text-white rounded-lg text-sm font-medium disabled:opacity-50">Отправить Push</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
