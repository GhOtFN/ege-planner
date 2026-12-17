"use client";
import { useState, useEffect, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "../providers/AuthProvider";
import {
  Shield, LogIn, ShieldAlert, ShieldCheck, Users, Activity, MessageCircle, MessagesSquare,
  Send, Bell, X, Globe2, MonitorSmartphone, KeyRound, Pencil, ArrowUp, ArrowDown,
  SlidersHorizontal, Eye, EyeOff, Loader2, Search, Trash2, LayoutGrid, FolderOpen,
  ExternalLink, Clock, RefreshCw, AlertTriangle, FileText, ChevronRight,
} from "lucide-react";
import { API_URL, apiFetch } from "../lib/api";
import { useSiteSettings } from "../providers/SiteSettingsProvider";

function fileUrl(url?: string | null) {
  if (!url) return "";
  if (/^https?:\/\//.test(url)) return url;
  return `${API_URL}${url}`;
}


type LogSortKey = "created_at" | "actor" | "action" | "ip" | "device";
type ReqSortKey = "created_at" | "user" | "request" | "ip" | "device";
type SortState<K extends string> = { key: K; dir: "asc" | "desc" };
type Tab = "users" | "boards" | "files" | "logs" | "requests" | "platformChats" | "buttons" | "chat";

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

function formatSize(bytes?: number | null) {
  const value = Number(bytes || 0);
  if (value < 1024) return `${value} Б`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} КБ`;
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} МБ`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} ГБ`;
}

function tgWebUrl(telegramId?: number | string | null) {
  if (!telegramId) return null;
  return `https://t.me/user?id=${telegramId}`;
}

function roleBadge(role: string) {
  const cls = role === "superadmin"
    ? "bg-purple-100 text-purple-700"
    : role === "admin"
      ? "bg-blue-100 text-blue-700"
      : "bg-gray-100 text-gray-600";
  return <span className={`px-2 py-1 rounded text-xs font-semibold ${cls}`}>{role}</span>;
}

export default function AdminPage() {
  const { user } = useAuth();
  const { setHidden: setSiteHidden } = useSiteSettings();
  const router = useRouter();
  const isSuperadmin = user?.role === "superadmin";

  const [tab, setTab] = useState<Tab>("users");
  const [users, setUsers] = useState<any[]>([]);
  const [logs, setLogs] = useState<any[]>([]);
  const [requestLogs, setRequestLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [listLoading, setListLoading] = useState(false);

  // Поиск
  const [userQuery, setUserQuery] = useState("");
  const [logQuery, setLogQuery] = useState("");
  const [reqQuery, setReqQuery] = useState("");
  const [boardsQuery, setBoardsQuery] = useState("");
  const [filesQuery, setFilesQuery] = useState("");
  const [platformQuery, setPlatformQuery] = useState("");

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

  // Детали пользователя
  const [selectedUser, setSelectedUser] = useState<any | null>(null);
  const [overview, setOverview] = useState<any | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);

  // Модалка действий (без пароля для входа под пользователем)
  const [actionModal, setActionModal] = useState<{ type: "impersonate" | "grant" | "revoke"; userId: string; email: string } | null>(null);
  const [password, setPassword] = useState("");
  const [actionLoading, setActionLoading] = useState(false);

  // Удаление пользователя
  const [deleteUser, setDeleteUser] = useState<any | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);

  // Чат с ботом
  const [chatUser, setChatUser] = useState<any>(null);
  const [messages, setMessages] = useState<any[]>([]);
  const [pushTitle, setPushTitle] = useState("");
  const [pushBody, setPushBody] = useState("");
  const [tgText, setTgText] = useState("");
  const [sending, setSending] = useState(false);

  // Хранилища
  const [boards, setBoards] = useState<any[]>([]);
  const [files, setFiles] = useState<any[]>([]);
  const [filesTotalSize, setFilesTotalSize] = useState(0);
  const [storageLoading, setStorageLoading] = useState(false);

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
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string, type: "success" | "error" = "success") => {
    setToast({ msg, type });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4000);
  }, []);

  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);

  const fetchUsers = useCallback(async (q = userQuery) => {
    setListLoading(true);
    const res = await apiFetch(`/admin/users${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ""}`);
    if (res.ok) setUsers(await res.json());
    else showToast("Ошибка доступа", "error");
    setListLoading(false);
  }, [userQuery, showToast]);

  const fetchLogs = useCallback(async (q = logQuery) => {
    setListLoading(true);
    const res = await apiFetch(`/admin/logs${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ""}`);
    if (res.ok) setLogs(await res.json());
    setListLoading(false);
  }, [logQuery]);

  const fetchRequestLogs = useCallback(async (q = reqQuery) => {
    setListLoading(true);
    const res = await apiFetch(`/admin/request-logs${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ""}`);
    if (res.ok) setRequestLogs(await res.json());
    setListLoading(false);
  }, [reqQuery]);

  const fetchBoards = useCallback(async (q = boardsQuery) => {
    setStorageLoading(true);
    const res = await apiFetch(`/admin/boards${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ""}`);
    if (res.ok) setBoards(await res.json());
    setStorageLoading(false);
  }, [boardsQuery]);

  const fetchFiles = useCallback(async (q = filesQuery) => {
    setStorageLoading(true);
    const res = await apiFetch(`/admin/files${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ""}`);
    if (res.ok) {
      const data = await res.json();
      setFiles(data.files || []);
      setFilesTotalSize(data.total_size || 0);
    }
    setStorageLoading(false);
  }, [filesQuery]);

  const fetchPlatformChats = useCallback(async (q = platformQuery) => {
    setListLoading(true);
    const res = await apiFetch(`/admin/chats${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ""}`);
    if (res.ok) setPlatformChats(await res.json());
    else showToast("Доступно только суперадмину", "error");
    setListLoading(false);
  }, [platformQuery, showToast]);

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

  const fetchData = useCallback(async () => {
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
  }, [router, showToast]);

  useEffect(() => { fetchData(); }, [fetchData]);

  useEffect(() => {
    if (tab === "boards") void fetchBoards(boardsQuery);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  useEffect(() => {
    if (tab === "files") void fetchFiles(filesQuery);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  useEffect(() => {
    if (tab === "requests") void fetchRequestLogs(reqQuery);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  useEffect(() => {
    if (tab === "platformChats" && isSuperadmin) void fetchPlatformChats(platformQuery);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, isSuperadmin]);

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
    setPlatformMessages([]);
    setPlatformKey("");
    const res = await apiFetch(`/admin/chats/${chat.id}/messages`);
    if (res.ok) {
      const data = await res.json();
      setPlatformMessages(data.messages || []);
      setPlatformKey(data.encryption_key || "");
    }
  };

  const openUserOverview = async (u: any) => {
    setSelectedUser(u);
    setOverview(null);
    setOverviewLoading(true);
    const res = await apiFetch(`/admin/users/${u.id}/overview`);
    if (res.ok) setOverview(await res.json());
    else showToast("Не удалось загрузить данные пользователя", "error");
    setOverviewLoading(false);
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
      void fetchUsers(userQuery);
      if (selectedUser?.id === userEdit.id) void openUserOverview({ ...selectedUser, username: body.username || selectedUser.username });
    } else {
      const data = await res.json().catch(() => ({}));
      showToast(data.detail || "Ошибка обновления", "error");
    }
    setEditLoading(false);
  };

  const confirmDeleteUser = async () => {
    if (!deleteUser || deleteLoading) return;
    setDeleteLoading(true);
    const target = deleteUser;
    const res = await apiFetch(`/admin/users/${target.id}`, { method: "DELETE" });
    if (res.ok) {
      showToast("Пользователь удалён");
      setDeleteUser(null);
      if (selectedUser?.id === target.id) setSelectedUser(null);
      if (overview?.user?.id === target.id) setOverview(null);
      void fetchUsers(userQuery);
    } else {
      const data = await res.json().catch(() => ({}));
      showToast(data.detail || "Не удалось удалить пользователя", "error");
    }
    setDeleteLoading(false);
  };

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
      void loadChat(chatUser);
    } else {
      showToast("Ошибка (TG не привязан?)", "error");
    }
    setSending(false);
  };

  const handleAction = async () => {
    if (!actionModal) return;
    const needsPassword = actionModal.type !== "impersonate";
    if (needsPassword && !password) return showToast("Введите ваш пароль", "error");
    setActionLoading(true);
    let endpoint = "";
    if (actionModal.type === "impersonate") endpoint = `/admin/impersonate/${actionModal.userId}`;
    if (actionModal.type === "grant") endpoint = `/admin/grant-admin/${actionModal.userId}`;
    if (actionModal.type === "revoke") endpoint = `/admin/revoke-admin/${actionModal.userId}`;

    const res = await apiFetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(needsPassword ? { password } : {}),
    });

    if (res.ok) {
      if (actionModal.type === "impersonate") {
        const data = await res.json();
        const originalToken = localStorage.getItem("access_token");
        if (originalToken) sessionStorage.setItem("original_admin_token", originalToken);
        sessionStorage.setItem("impersonation_token", data.access_token);
        showToast("Вход выполнен. Перенаправление...");
        setTimeout(() => { window.location.href = "/"; }, 700);
      } else {
        showToast("Действие выполнено");
        setActionModal(null); setPassword("");
        void fetchUsers(userQuery);
        if (selectedUser) void openUserOverview(selectedUser);
      }
    } else {
      const err = await res.json().catch(() => ({}));
      showToast(err.detail || "Ошибка", "error");
    }
    setActionLoading(false);
  };

  if (loading && users.length === 0) {
    return <div className="p-10 text-center flex items-center justify-center gap-2 text-gray-500"><Loader2 className="animate-spin" size={18} /> Загрузка...</div>;
  }

  const tabBtnClass = (key: Tab) => `pb-2 px-2 flex items-center gap-2 font-medium whitespace-nowrap ${tab === key ? "border-b-2 border-blue-600 text-blue-600" : "text-gray-500"}`;

  return (
    <div className="max-w-6xl mx-auto p-3 sm:p-6 mt-4 sm:mt-10 relative">
      {toast && (
        <div className={`fixed top-4 right-4 z-[400] px-5 py-3 rounded-xl shadow-lg text-white font-medium text-sm max-w-[85vw] ${toast.type === "success" ? "bg-green-600" : "bg-red-600"}`}>
          {toast.msg}
        </div>
      )}

      {/* Подтверждение действий с ролью / входом */}
      {actionModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[300] p-4" onClick={() => !actionLoading && (setActionModal(null), setPassword(""))}>
          <div className="bg-white p-5 sm:p-6 rounded-2xl w-full max-w-sm shadow-xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold mb-1">
              {actionModal.type === "impersonate" ? "Войти как пользователь" : actionModal.type === "grant" ? "Выдать права админа" : "Забрать права админа"}
            </h3>
            <p className="text-sm text-gray-500 mb-4 break-all">{actionModal.email}</p>
            {actionModal.type === "impersonate" ? (
              <p className="text-xs text-gray-500 bg-blue-50 border border-blue-100 rounded-xl p-3 mb-4">
                Вы войдёте в аккаунт этого пользователя без ввода пароля. Ваш админский токен сохранится — его можно будет вернуть.
              </p>
            ) : (
              <input
                type="password"
                value={password}
                onChange={e => setPassword(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void handleAction(); } }}
                className="w-full border p-2.5 rounded-xl mb-4 outline-none focus:ring-2 focus:ring-blue-500/30"
                placeholder="Ваш пароль"
                autoFocus
              />
            )}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => { setActionModal(null); setPassword(""); }} className="px-4 py-2 border rounded-xl hover:bg-gray-50 text-sm">Отмена</button>
              <button type="button" onClick={handleAction} disabled={actionLoading || (actionModal.type !== "impersonate" && !password)} className="px-4 py-2 bg-blue-600 text-white rounded-xl text-sm font-medium disabled:opacity-50 inline-flex items-center gap-1.5">
                {actionLoading && <Loader2 size={14} className="animate-spin" />} Подтвердить
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Удаление пользователя */}
      {deleteUser && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[300] p-4" onClick={() => !deleteLoading && setDeleteUser(null)}>
          <div className="bg-white p-5 sm:p-6 rounded-2xl w-full max-w-sm shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="w-11 h-11 rounded-2xl bg-red-50 text-red-500 flex items-center justify-center mb-3"><AlertTriangle size={20} /></div>
            <h3 className="text-lg font-bold text-gray-900">Удалить пользователя?</h3>
            <p className="text-sm text-gray-500 mt-1">
              Аккаунт <span className="font-semibold text-gray-700">{deleteUser.username || deleteUser.email}</span> будет удалён вместе с задачами, предметами, досками и чатами. Действие нельзя отменить.
            </p>
            <div className="flex gap-2 mt-5">
              <button type="button" onClick={() => setDeleteUser(null)} disabled={deleteLoading} className="flex-1 px-4 py-2.5 border rounded-xl hover:bg-gray-50 text-sm font-medium disabled:opacity-50">Отмена</button>
              <button type="button" onClick={confirmDeleteUser} disabled={deleteLoading} className="flex-1 px-4 py-2.5 bg-red-500 text-white rounded-xl hover:bg-red-600 text-sm font-semibold disabled:opacity-50 inline-flex items-center justify-center gap-1.5">
                {deleteLoading ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={15} />} Удалить
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Редактирование пользователя */}
      {userEdit && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[300] p-4" onClick={() => !editLoading && setUserEdit(null)}>
          <div className="bg-white p-5 sm:p-6 rounded-2xl w-full max-w-sm shadow-xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold mb-1">Изменить пользователя</h3>
            <p className="text-xs text-gray-500 mb-4">Главный администратор может изменить логин и пароль без входа в аккаунт.</p>
            <label className="text-xs font-semibold text-gray-500 uppercase">Логин</label>
            <input
              value={editUsername}
              onChange={e => setEditUsername(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void saveUserEdit(); } }}
              className="w-full border p-2.5 rounded-xl mb-3 mt-1 outline-none focus:ring-2 focus:ring-blue-500/30"
              placeholder="Новый логин"
              autoFocus
            />
            <label className="text-xs font-semibold text-gray-500 uppercase">Новый пароль</label>
            <input
              type="password"
              value={editPassword}
              onChange={e => setEditPassword(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void saveUserEdit(); } }}
              className="w-full border p-2.5 rounded-xl mb-4 mt-1 outline-none focus:ring-2 focus:ring-blue-500/30"
              placeholder="Оставьте пустым, чтобы не менять"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => { setUserEdit(null); setEditPassword(""); }} className="px-4 py-2 border rounded-xl hover:bg-gray-50 text-sm">Отмена</button>
              <button type="button" onClick={saveUserEdit} disabled={editLoading} className="px-4 py-2 bg-blue-600 text-white rounded-xl text-sm font-medium disabled:opacity-50 inline-flex items-center gap-1.5">
                {editLoading && <Loader2 size={14} className="animate-spin" />} Сохранить
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Карточка пользователя */}
      {selectedUser && (
        <div className="fixed inset-0 bg-black/50 flex items-end sm:items-center justify-center z-[250] sm:p-4" onClick={() => setSelectedUser(null)}>
          <div className="w-full sm:max-w-3xl max-h-[92dvh] overflow-y-auto bg-white rounded-t-3xl sm:rounded-2xl shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="sticky top-0 z-10 bg-white/95 backdrop-blur border-b px-4 sm:px-6 py-4 flex items-start gap-3">
              {overview?.user?.avatar_url ? (
                <img src={fileUrl(overview.user.avatar_url)} alt="" className="w-12 h-12 rounded-full object-cover shrink-0" />
              ) : (
                <div className="w-12 h-12 rounded-full bg-blue-50 text-blue-600 flex items-center justify-center font-bold shrink-0">
                  {(selectedUser.username || selectedUser.email || "?").slice(0, 1).toUpperCase()}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="font-bold text-gray-900 truncate text-base sm:text-lg">{selectedUser.username || selectedUser.email}</div>
                <div className="text-xs text-gray-400 truncate">{selectedUser.email || selectedUser.id}</div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  {roleBadge(selectedUser.role)}
                  {selectedUser.telegram_id ? (
                    <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-sky-50 text-sky-700">Telegram привязан</span>
                  ) : (
                    <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-gray-100 text-gray-500">Telegram не привязан</span>
                  )}
                </div>
              </div>
              <button type="button" onClick={() => setSelectedUser(null)} className="p-1.5 rounded-lg text-gray-400 hover:bg-gray-100 hover:text-gray-600 shrink-0"><X size={20} /></button>
            </div>

            <div className="p-4 sm:p-6 space-y-5">
              {/* Кнопки действий */}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => { void openUserOverview(selectedUser); }}
                  disabled={overviewLoading}
                  className="inline-flex items-center gap-1.5 text-sm bg-gray-100 px-3 py-2 rounded-xl hover:bg-gray-200 text-gray-700 font-medium disabled:opacity-50"
                >
                  <RefreshCw size={15} className={overviewLoading ? "animate-spin" : ""} /> Обновить
                </button>
                <button
                  type="button"
                  onClick={() => loadChat(selectedUser)}
                  className="inline-flex items-center gap-1.5 text-sm bg-purple-50 px-3 py-2 rounded-xl hover:bg-purple-100 text-purple-700 font-medium"
                >
                  <MessageCircle size={15} /> Чат с ботом
                </button>
                {isSuperadmin && (
                  <button
                    type="button"
                    onClick={() => { setUserEdit({ id: selectedUser.id, username: selectedUser.username || "" }); setEditUsername(selectedUser.username || ""); setEditPassword(""); }}
                    className="inline-flex items-center gap-1.5 text-sm bg-amber-50 px-3 py-2 rounded-xl hover:bg-amber-100 text-amber-700 font-medium"
                  >
                    <Pencil size={15} /> Изменить
                  </button>
                )}
                {selectedUser.id !== user?.id && (
                  <button
                    type="button"
                    onClick={() => setActionModal({ type: "impersonate", userId: selectedUser.id, email: selectedUser.username || selectedUser.email })}
                    className="inline-flex items-center gap-1.5 text-sm bg-gray-100 px-3 py-2 rounded-xl hover:bg-gray-200 text-gray-700 font-medium"
                  >
                    <LogIn size={15} /> Войти
                  </button>
                )}
                {selectedUser.role !== "superadmin" && selectedUser.id !== user?.id && (isSuperadmin || selectedUser.role === "user") && (
                  <button
                    type="button"
                    onClick={() => setDeleteUser(selectedUser)}
                    className="inline-flex items-center gap-1.5 text-sm bg-red-50 px-3 py-2 rounded-xl hover:bg-red-100 text-red-600 font-medium"
                  >
                    <Trash2 size={15} /> Удалить
                  </button>
                )}
              </div>

              {/* Telegram */}
              <div className={`rounded-2xl border p-4 ${selectedUser.telegram_id ? "bg-sky-50/60 border-sky-100" : "bg-gray-50 border-gray-200"}`}>
                <div className="flex items-center gap-2 font-semibold text-gray-800 text-sm">
                  <Send size={16} className={selectedUser.telegram_id ? "text-sky-600" : "text-gray-400"} />
                  Чат в Telegram
                </div>
                {selectedUser.telegram_id ? (
                  <div className="mt-2 space-y-2">
                    <p className="text-xs text-gray-600">
                      Telegram привязан · ID <span className="font-mono">{selectedUser.telegram_id}</span>
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <a
                        href={tgWebUrl(selectedUser.telegram_id) || "#"}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 text-sm font-medium text-white bg-sky-500 hover:bg-sky-600 px-3 py-2 rounded-xl"
                      >
                        <ExternalLink size={15} /> Открыть чат в Telegram
                      </a>
                      <a
                        href={`tg://user?id=${selectedUser.telegram_id}`}
                        className="inline-flex items-center gap-1.5 text-sm font-medium text-sky-700 bg-white border border-sky-200 hover:bg-sky-50 px-3 py-2 rounded-xl"
                      >
                        Открыть в приложении
                      </a>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-gray-500 mt-2">Telegram не привязан — пользователь ещё не подключал бота.</p>
                )}
              </div>

              {overviewLoading && !overview ? (
                <div className="py-10 flex items-center justify-center gap-2 text-gray-400 text-sm"><Loader2 size={18} className="animate-spin" /> Загружаем данные…</div>
              ) : overview ? (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                    {[
                      { label: "Досок", value: overview.counts?.boards ?? 0 },
                      { label: "Чатов", value: overview.counts?.chats ?? 0 },
                      { label: "Предметов", value: overview.counts?.subjects ?? 0 },
                      { label: "Занятий", value: overview.counts?.tasks ?? 0 },
                      { label: "Действий", value: overview.counts?.events ?? 0 },
                      { label: "Запросов", value: overview.counts?.requests ?? 0 },
                    ].map((item) => (
                      <div key={item.label} className="rounded-2xl border bg-white p-3">
                        <div className="text-[11px] text-gray-400">{item.label}</div>
                        <div className="text-lg font-bold text-gray-800 mt-0.5">{item.value}</div>
                      </div>
                    ))}
                  </div>

                  {/* Доски пользователя */}
                  <div>
                    <div className="font-semibold text-gray-800 text-sm mb-2 flex items-center gap-2"><LayoutGrid size={16} className="text-violet-500" /> Доски пользователя</div>
                    {overview.boards?.length ? (
                      <div className="space-y-2">
                        {overview.boards.map((b: any) => (
                          <div key={b.id} className="rounded-xl border p-3 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="font-medium text-sm text-gray-800 truncate">{b.title || "Без названия"}</div>
                              <div className="text-[11px] text-gray-400 mt-0.5">
                                код {b.code} · {b.objects_count} объектов · {b.members_count} участников · {b.is_owner ? "владелец" : b.role}
                              </div>
                            </div>
                            <a href={`/boards/${b.id}`} target="_blank" rel="noreferrer" className="shrink-0 inline-flex items-center gap-1 text-xs font-medium text-violet-600 hover:underline">
                              Открыть <ChevronRight size={13} />
                            </a>
                          </div>
                        ))}
                      </div>
                    ) : <div className="text-xs text-gray-400">Досок нет</div>}
                  </div>

                  {/* Чаты пользователя */}
                  <div>
                    <div className="font-semibold text-gray-800 text-sm mb-2 flex items-center gap-2"><MessagesSquare size={16} className="text-sky-500" /> Чаты пользователя</div>
                    {overview.chats?.length ? (
                      <div className="space-y-2">
                        {overview.chats.map((c: any) => (
                          <div key={c.id} className="rounded-xl border p-3 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="font-medium text-sm text-gray-800 truncate">{c.title}</div>
                              <div className="text-[11px] text-gray-400 mt-0.5">
                                {c.type === "group" ? "группа" : "личный"} · {c.message_count} сообщений{c.deleted_count ? ` · удалено: ${c.deleted_count}` : ""} · {c.updated_at ? new Date(c.updated_at).toLocaleString("ru-RU") : ""}
                              </div>
                            </div>
                            {overview.chats_full_access && (
                              <button
                                type="button"
                                onClick={async () => {
                                  setSelectedUser(null);
                                  setTab("platformChats");
                                  setPlatformQuery("");
                                  const res = await apiFetch("/admin/chats");
                                  if (res.ok) {
                                    const list = await res.json();
                                    setPlatformChats(list);
                                    const chat = list.find((pc: any) => pc.id === c.id);
                                    if (chat) void openPlatformChat(chat);
                                  }
                                }}
                                className="shrink-0 text-xs font-medium text-sky-600 hover:underline"
                              >
                                Открыть
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    ) : <div className="text-xs text-gray-400">Чатов нет</div>}
                  </div>

                  {/* Действия пользователя */}
                  <div>
                    <div className="font-semibold text-gray-800 text-sm mb-2 flex items-center gap-2"><Activity size={16} className="text-blue-500" /> Последние действия</div>
                    {overview.actions?.length ? (
                      <div className="border rounded-xl overflow-x-auto">
                        <table className="w-full text-left text-xs min-w-[560px]">
                          <thead className="bg-gray-50 border-b">
                            <tr>
                              <th className="p-2.5 font-medium text-gray-500">Время</th>
                              <th className="p-2.5 font-medium text-gray-500">Действие</th>
                              <th className="p-2.5 font-medium text-gray-500">Запрос</th>
                              <th className="p-2.5 font-medium text-gray-500">IP</th>
                            </tr>
                          </thead>
                          <tbody>
                            {overview.actions.map((a: any) => (
                              <tr key={a.id} className="border-b last:border-0">
                                <td className="p-2.5 whitespace-nowrap text-gray-500">{a.created_at ? new Date(a.created_at).toLocaleString("ru-RU") : "—"}</td>
                                <td className="p-2.5">
                                  <span className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-700 font-medium">{a.action}</span>
                                </td>
                                <td className="p-2.5 font-mono text-gray-500">{a.method ? `${a.method} ${a.path || ""}` : "—"}</td>
                                <td className="p-2.5 font-mono text-gray-500">{a.ip_address || "—"}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : <div className="text-xs text-gray-400">Действий пока нет</div>}
                  </div>
                </>
              ) : null}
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
        <button onClick={() => setTab("users")} className={tabBtnClass("users")}>
          <Users size={18} /> Пользователи
        </button>
        <button onClick={() => setTab("boards")} className={tabBtnClass("boards")}>
          <LayoutGrid size={18} /> Доски
        </button>
        <button onClick={() => setTab("files")} className={tabBtnClass("files")}>
          <FolderOpen size={18} /> Файлы чата
        </button>
        <button onClick={() => setTab("logs")} className={tabBtnClass("logs")}>
          <Activity size={18} /> Журнал действий
        </button>
        <button onClick={() => setTab("requests")} className={tabBtnClass("requests")}>
          <Globe2 size={18} /> HTTP-запросы
        </button>
        {isSuperadmin && (
          <button onClick={() => setTab("platformChats")} className={tabBtnClass("platformChats")}>
            <MessagesSquare size={18} /> Чаты платформы
          </button>
        )}
        {isSuperadmin && (
          <button onClick={() => { setTab("buttons"); void fetchSiteButtons(); }} className={tabBtnClass("buttons")}>
            <SlidersHorizontal size={18} /> Кнопки сайта
          </button>
        )}
        {chatUser && (
          <button onClick={() => setTab("chat")} className={tabBtnClass("chat")}>
            <MessageCircle size={18} /> Бот: {chatUser.username || chatUser.email}
          </button>
        )}
      </div>

      {/* ───────── Пользователи ───────── */}
      {tab === "users" && (
        <div className="space-y-3">
          <form
            onSubmit={(e) => { e.preventDefault(); void fetchUsers(userQuery); }}
            className="flex gap-2"
          >
            <div className="relative flex-1">
              <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                value={userQuery}
                onChange={(e) => setUserQuery(e.target.value)}
                placeholder="Поиск по логину, email, роли, Telegram ID…"
                className="w-full bg-white border rounded-xl pl-9 pr-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-blue-500/30"
              />
            </div>
            <button type="submit" className="px-4 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 inline-flex items-center gap-1.5 shrink-0">
              {listLoading ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />} Найти
            </button>
          </form>
          <div className="bg-white rounded-xl shadow overflow-x-auto">
            <table className="w-full text-left min-w-[560px]">
              <thead className="bg-gray-50 border-b">
                <tr>
                  <th className="p-4 font-medium text-gray-600">Пользователь</th>
                  <th className="p-4 font-medium text-gray-600">Роль</th>
                  <th className="p-4 font-medium text-gray-600">Telegram</th>
                  <th className="p-4 font-medium text-gray-600">Действия</th>
                </tr>
              </thead>
              <tbody>
                {users.length === 0 && (
                  <tr><td colSpan={4} className="p-8 text-center text-gray-400 text-sm">Пользователи не найдены</td></tr>
                )}
                {users.map(u => (
                  <tr key={u.id} className="border-b last:border-0 hover:bg-gray-50">
                    <td className="p-4">
                      <button type="button" onClick={() => void openUserOverview(u)} className="flex items-center gap-2.5 text-left group">
                        {u.avatar_url ? (
                          <img src={fileUrl(u.avatar_url)} alt="" className="w-8 h-8 rounded-full object-cover shrink-0" />
                        ) : (
                          <span className="w-8 h-8 rounded-full bg-gray-100 text-gray-500 flex items-center justify-center text-xs font-bold shrink-0">
                            {(u.username || u.email || "?").slice(0, 1).toUpperCase()}
                          </span>
                        )}
                        <span className="min-w-0">
                          <span className="block font-medium text-gray-800 group-hover:text-blue-600 truncate">{u.username || u.email}</span>
                          {u.username && u.email && <span className="block text-xs text-gray-400 truncate">{u.email}</span>}
                        </span>
                      </button>
                    </td>
                    <td className="p-4">{roleBadge(u.role)}</td>
                    <td className="p-4 text-xs">
                      {u.telegram_id ? (
                        <a href={tgWebUrl(u.telegram_id) || "#"} target="_blank" rel="noreferrer" className="text-sky-600 hover:underline font-medium">Открыть чат</a>
                      ) : <span className="text-gray-400">не привязан</span>}
                    </td>
                    <td className="p-4">
                      <div className="flex gap-2 flex-wrap">
                        <button onClick={() => void openUserOverview(u)} className="flex items-center gap-1 text-sm bg-blue-50 px-3 py-1.5 rounded-lg hover:bg-blue-100 text-blue-700">
                          <Users size={14} /> Профиль
                        </button>
                        <button onClick={() => loadChat(u)} className="flex items-center gap-1 text-sm bg-purple-50 px-3 py-1.5 rounded-lg hover:bg-purple-100 text-purple-700">
                          <MessageCircle size={14} /> Бот-чат
                        </button>
                        {u.id !== user?.id && (
                          <button onClick={() => setActionModal({ type: "impersonate", userId: u.id, email: u.username || u.email })} className="flex items-center gap-1 text-sm bg-gray-100 px-3 py-1.5 rounded-lg hover:bg-gray-200 text-gray-700">
                            <LogIn size={14} /> Войти
                          </button>
                        )}
                        {isSuperadmin && u.role === "user" && (
                          <button onClick={() => setActionModal({ type: "grant", userId: u.id, email: u.username || u.email })} className="flex items-center gap-1 text-sm bg-emerald-50 px-3 py-1.5 rounded-lg text-emerald-700 hover:bg-emerald-100">
                            <ShieldCheck size={14} /> Дать админа
                          </button>
                        )}
                        {isSuperadmin && u.role === "admin" && (
                          <button onClick={() => setActionModal({ type: "revoke", userId: u.id, email: u.username || u.email })} className="flex items-center gap-1 text-sm bg-red-50 px-3 py-1.5 rounded-lg text-red-700 hover:bg-red-100">
                            <ShieldAlert size={14} /> Забрать админа
                          </button>
                        )}
                        {u.id !== user?.id && u.role !== "superadmin" && (isSuperadmin || u.role === "user") && (
                          <button onClick={() => setDeleteUser(u)} className="flex items-center gap-1 text-sm bg-red-50 px-3 py-1.5 rounded-lg hover:bg-red-100 text-red-600">
                            <Trash2 size={14} /> Удалить
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ───────── Доски сайта ───────── */}
      {tab === "boards" && (
        <div className="space-y-3">
          <form onSubmit={(e) => { e.preventDefault(); void fetchBoards(boardsQuery); }} className="flex gap-2">
            <div className="relative flex-1">
              <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                value={boardsQuery}
                onChange={(e) => setBoardsQuery(e.target.value)}
                placeholder="Поиск по названию, коду, владельцу…"
                className="w-full bg-white border rounded-xl pl-9 pr-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-blue-500/30"
              />
            </div>
            <button type="submit" className="px-4 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 inline-flex items-center gap-1.5 shrink-0">
              {storageLoading ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />} Найти
            </button>
          </form>
          <div className="bg-white rounded-xl shadow overflow-x-auto">
            <div className="px-4 py-2 text-[11px] text-gray-400 border-b bg-gray-50/50">Всего досок: {boards.length}. Хранилище всех совместных досок сайта.</div>
            <table className="w-full text-left text-sm min-w-[760px]">
              <thead className="bg-gray-50 border-b">
                <tr>
                  <th className="p-3.5 font-medium text-gray-600">Доска</th>
                  <th className="p-3.5 font-medium text-gray-600">Владелец</th>
                  <th className="p-3.5 font-medium text-gray-600">Объектов</th>
                  <th className="p-3.5 font-medium text-gray-600">Участников</th>
                  <th className="p-3.5 font-medium text-gray-600">Размер</th>
                  <th className="p-3.5 font-medium text-gray-600">Обновлена</th>
                  <th className="p-3.5 font-medium text-gray-600"></th>
                </tr>
              </thead>
              <tbody>
                {boards.length === 0 && <tr><td colSpan={7} className="p-8 text-center text-gray-400">Досок не найдено</td></tr>}
                {boards.map((b) => (
                  <tr key={b.id} className="border-b last:border-0 hover:bg-gray-50">
                    <td className="p-3.5">
                      <div className="font-medium text-gray-800">{b.title || "Без названия"}</div>
                      <div className="text-[11px] text-gray-400 font-mono">код {b.code}</div>
                    </td>
                    <td className="p-3.5 text-xs text-gray-600">{b.owner}</td>
                    <td className="p-3.5 text-xs text-gray-600">{b.objects_count}</td>
                    <td className="p-3.5 text-xs text-gray-600">{b.members_count}</td>
                    <td className="p-3.5 text-xs text-gray-500">{formatSize(b.size_bytes)}</td>
                    <td className="p-3.5 text-xs text-gray-500 whitespace-nowrap">{b.updated_at ? new Date(b.updated_at).toLocaleString("ru-RU") : "—"}</td>
                    <td className="p-3.5">
                      <a href={`/boards/${b.id}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-violet-600 hover:underline whitespace-nowrap">
                        Открыть <ExternalLink size={13} />
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ───────── Файлы чата ───────── */}
      {tab === "files" && (
        <div className="space-y-3">
          <form onSubmit={(e) => { e.preventDefault(); void fetchFiles(filesQuery); }} className="flex gap-2">
            <div className="relative flex-1">
              <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                value={filesQuery}
                onChange={(e) => setFilesQuery(e.target.value)}
                placeholder="Поиск по имени файла, типу, отправителю, чату…"
                className="w-full bg-white border rounded-xl pl-9 pr-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-blue-500/30"
              />
            </div>
            <button type="submit" className="px-4 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 inline-flex items-center gap-1.5 shrink-0">
              {storageLoading ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />} Найти
            </button>
          </form>
          <div className="bg-white rounded-xl shadow overflow-x-auto">
            <div className="px-4 py-2 text-[11px] text-gray-400 border-b bg-gray-50/50">Файлов: {files.length} · общий размер: {formatSize(filesTotalSize)}</div>
            <table className="w-full text-left text-sm min-w-[760px]">
              <thead className="bg-gray-50 border-b">
                <tr>
                  <th className="p-3.5 font-medium text-gray-600">Файл</th>
                  <th className="p-3.5 font-medium text-gray-600">Тип</th>
                  <th className="p-3.5 font-medium text-gray-600">Отправитель</th>
                  <th className="p-3.5 font-medium text-gray-600">Чат</th>
                  <th className="p-3.5 font-medium text-gray-600">Размер</th>
                  <th className="p-3.5 font-medium text-gray-600">Загружен</th>
                </tr>
              </thead>
              <tbody>
                {files.length === 0 && <tr><td colSpan={6} className="p-8 text-center text-gray-400">Файлов не найдено</td></tr>}
                {files.map((f) => (
                  <tr key={f.id} className="border-b last:border-0 hover:bg-gray-50">
                    <td className="p-3.5">
                      <div className="flex items-center gap-2 min-w-0">
                        {f.kind === "image" ? (
                          <img src={fileUrl(f.url)} alt="" className="w-9 h-9 rounded-lg object-cover shrink-0 bg-gray-100" />
                        ) : (
                          <span className="w-9 h-9 rounded-lg bg-gray-100 text-gray-500 flex items-center justify-center shrink-0"><FileText size={16} /></span>
                        )}
                        <div className="min-w-0">
                          <a href={fileUrl(f.url)} target="_blank" rel="noreferrer" className="font-medium text-blue-600 hover:underline truncate block max-w-[220px]">
                            {f.kind === "video_note" ? "Видеокружок" : f.name}
                          </a>
                          {f.message_deleted && <span className="text-[10px] uppercase font-bold px-1.5 py-0.5 rounded bg-red-50 text-red-500">сообщение удалено</span>}
                        </div>
                      </div>
                    </td>
                    <td className="p-3.5 text-xs text-gray-500">
                      <span className="px-2 py-0.5 rounded bg-gray-100 text-gray-600 font-medium">{f.kind}</span>
                      <div className="text-[10px] text-gray-400 mt-0.5">{f.mime}</div>
                    </td>
                    <td className="p-3.5 text-xs text-gray-600">{f.uploader?.username || f.uploader?.email || "—"}</td>
                    <td className="p-3.5 text-xs text-gray-600 max-w-[180px] truncate">{f.conversation_title || "—"}</td>
                    <td className="p-3.5 text-xs text-gray-500 whitespace-nowrap">{formatSize(f.size)}</td>
                    <td className="p-3.5 text-xs text-gray-500 whitespace-nowrap">{f.created_at ? new Date(f.created_at).toLocaleString("ru-RU") : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ───────── Журнал действий ───────── */}
      {tab === "logs" && (
        <div className="space-y-3">
          <form onSubmit={(e) => { e.preventDefault(); void fetchLogs(logQuery); }} className="flex gap-2">
            <div className="relative flex-1">
              <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                value={logQuery}
                onChange={(e) => setLogQuery(e.target.value)}
                placeholder="Поиск по пользователю, действию, IP, городу, устройству, пути…"
                className="w-full bg-white border rounded-xl pl-9 pr-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-blue-500/30"
              />
            </div>
            {logQuery && (
              <button type="button" onClick={() => { setLogQuery(""); void fetchLogs(""); }} className="px-3 py-2.5 rounded-xl border bg-white text-gray-500 hover:bg-gray-50 text-sm shrink-0" title="Очистить">
                <X size={16} />
              </button>
            )}
            <button type="submit" className="px-4 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 inline-flex items-center gap-1.5 shrink-0">
              {listLoading ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />} Найти
            </button>
          </form>
          <div className="bg-white rounded-xl shadow overflow-x-auto">
            <div className="px-3 md:px-4 py-2 text-[11px] text-gray-400 border-b bg-gray-50/50 whitespace-nowrap">
              {logQuery.trim() ? `Результаты поиска «${logQuery.trim()}»: ${sortedLogs.length}` : `Записей: ${logs.length}`}. Нажмите на заголовок столбца, чтобы отсортировать.
            </div>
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
                  <tr><td colSpan={5} className="p-8 text-center text-gray-400">{logQuery.trim() ? "Ничего не найдено" : "Записей пока нет"}</td></tr>
                )}
                {sortedLogs.map(log => (
                  <tr key={log.id} className="border-b last:border-0 hover:bg-gray-50">
                    <td className="p-4 whitespace-nowrap">{log.created_at ? new Date(log.created_at).toLocaleString("ru-RU") : "—"}</td>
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
        </div>
      )}

      {/* ───────── HTTP-запросы ───────── */}
      {tab === "requests" && (
        <div className="space-y-3">
          <form onSubmit={(e) => { e.preventDefault(); void fetchRequestLogs(reqQuery); }} className="flex gap-2">
            <div className="relative flex-1">
              <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                value={reqQuery}
                onChange={(e) => setReqQuery(e.target.value)}
                placeholder="Поиск по пользователю, методу, пути, статусу, IP, устройству…"
                className="w-full bg-white border rounded-xl pl-9 pr-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-blue-500/30"
              />
            </div>
            {reqQuery && (
              <button type="button" onClick={() => { setReqQuery(""); void fetchRequestLogs(""); }} className="px-3 py-2.5 rounded-xl border bg-white text-gray-500 hover:bg-gray-50 text-sm shrink-0" title="Очистить">
                <X size={16} />
              </button>
            )}
            <button type="submit" className="px-4 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 inline-flex items-center gap-1.5 shrink-0">
              {listLoading ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />} Найти
            </button>
          </form>
          <div className="bg-white rounded-xl shadow overflow-x-auto">
            <div className="px-3 md:px-4 py-2 text-[11px] text-gray-400 border-b bg-gray-50/50 whitespace-nowrap">
              {reqQuery.trim() ? `Результаты поиска «${reqQuery.trim()}»: ${sortedRequestLogs.length}` : `Записей: ${requestLogs.length}`}. Нажмите на заголовок столбца, чтобы отсортировать.
            </div>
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
                  <tr><td colSpan={5} className="p-8 text-center text-gray-400">{reqQuery.trim() ? "Ничего не найдено" : "Записей пока нет"}</td></tr>
                )}
                {sortedRequestLogs.map(log => (
                  <tr key={log.id} className="border-b last:border-0 hover:bg-gray-50">
                    <td className="p-4 whitespace-nowrap text-xs text-gray-500">{log.created_at ? new Date(log.created_at).toLocaleString("ru-RU") : "—"}</td>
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
        </div>
      )}

      {/* ───────── Чаты платформы (только суперадмин) ───────── */}
      {tab === "platformChats" && isSuperadmin && (
        <div className="space-y-3">
          <form onSubmit={(e) => { e.preventDefault(); void fetchPlatformChats(platformQuery); }} className="flex gap-2">
            <div className="relative flex-1">
              <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                value={platformQuery}
                onChange={(e) => setPlatformQuery(e.target.value)}
                placeholder="Найти чат по пользователю (логин, email, ID) или названию…"
                className="w-full bg-white border rounded-xl pl-9 pr-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-blue-500/30"
              />
            </div>
            {platformQuery && (
              <button type="button" onClick={() => { setPlatformQuery(""); void fetchPlatformChats(""); }} className="px-3 py-2.5 rounded-xl border bg-white text-gray-500 hover:bg-gray-50 text-sm shrink-0" title="Очистить">
                <X size={16} />
              </button>
            )}
            <button type="submit" className="px-4 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 inline-flex items-center gap-1.5 shrink-0">
              {listLoading ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />} Найти
            </button>
          </form>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-white rounded-xl shadow overflow-hidden md:col-span-1">
              <div className="p-4 border-b font-bold flex items-center gap-2"><MessagesSquare size={18} /> Все чаты <span className="text-xs font-normal text-gray-400">({platformChats.length})</span></div>
              <div className="max-h-[600px] overflow-y-auto">
                {platformChats.length === 0 && <div className="p-6 text-center text-sm text-gray-400">{platformQuery.trim() ? "Чаты не найдены" : "Чатов пока нет"}</div>}
                {platformChats.map((chat) => (
                  <button
                    key={chat.id}
                    onClick={() => void openPlatformChat(chat)}
                    className={`w-full text-left p-3 border-b last:border-0 hover:bg-gray-50 ${selectedPlatformChat?.id === chat.id ? "bg-blue-50" : ""}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-sm text-gray-800 truncate">{chat.title}</span>
                      <span className="text-[10px] text-gray-400 shrink-0">{chat.message_count} сообщ.{chat.deleted_count ? ` · ${chat.deleted_count} удал.` : ""}</span>
                    </div>
                    <div className="text-[11px] text-gray-400 truncate mt-0.5">
                      {chat.members?.map((m: any) => m.username || m.email).filter(Boolean).join(", ")}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div className="bg-white rounded-xl shadow p-4 md:col-span-2 min-w-0">
              {selectedPlatformChat ? (
                <>
                  <div className="flex items-center justify-between mb-2 gap-2">
                    <h3 className="font-bold text-gray-800 truncate">{selectedPlatformChat.title}</h3>
                    <span className="text-xs text-gray-400 shrink-0">{selectedPlatformChat.type === "group" ? "группа" : "личный"}</span>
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
                      <div key={message.id} className={`border rounded-xl p-3 ${message.is_deleted ? "bg-red-50/50 border-red-200" : ""}`}>
                        <div className="text-xs text-gray-500 flex items-center justify-between gap-2 flex-wrap">
                          <span className="font-medium text-gray-700">{message.sender?.username || message.sender?.email || message.sender?.id}</span>
                          <span className="flex items-center gap-1.5">
                            {message.is_deleted && <span className="text-[10px] uppercase font-bold px-1.5 py-0.5 rounded bg-red-100 text-red-600">удалено</span>}
                            {message.is_edited && <span className="text-[10px] uppercase font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-700">изменено</span>}
                            {message.created_at ? new Date(message.created_at).toLocaleString("ru-RU") : ""}
                          </span>
                        </div>
                        {message.is_deleted && message.original_content && (
                          <div className="mt-1.5 text-xs text-gray-500">
                            <span className="font-semibold text-gray-600">Исходный текст:</span>{" "}
                            <span className="whitespace-pre-wrap text-gray-700">{message.original_content}</span>
                          </div>
                        )}
                        {message.is_edited && message.original_content && (
                          <div className="mt-1.5 text-xs text-amber-700 bg-amber-50 border border-amber-100 rounded-lg px-2 py-1.5">
                            <span className="font-semibold">Было:</span>{" "}
                            <span className="whitespace-pre-wrap">{message.original_content}</span>
                          </div>
                        )}
                        {message.content && (
                          <div className={`text-sm whitespace-pre-wrap mt-1 ${message.is_deleted ? "line-through text-gray-400" : "text-gray-800"}`}>{message.content}</div>
                        )}
                        {message.attachments?.map((att: any) => (
                          <a key={att.id} href={fileUrl(att.url)} target="_blank" rel="noreferrer" className="text-xs text-blue-600 underline block mt-1">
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
        </div>
      )}

      {/* ───────── Кнопки сайта ───────── */}
      {tab === "buttons" && isSuperadmin && (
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

      {/* ───────── Чат с ботом ───────── */}
      {tab === "chat" && chatUser && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="bg-white rounded-xl shadow p-4 h-[600px] flex flex-col">
            <h3 className="font-bold mb-3 flex items-center gap-2">
              История переписки с ботом
              <button onClick={() => { setChatUser(null); setTab("users"); }} className="ml-auto text-gray-400 hover:text-gray-600"><X size={16}/></button>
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

          <div className="space-y-4">
            <div className="bg-white rounded-xl shadow p-4">
              <h3 className="font-bold mb-2 flex items-center gap-2"><Send size={18} className="text-blue-500"/> Написать в Telegram</h3>
              <textarea
                value={tgText}
                onChange={e => setTgText(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void sendTg(); } }}
                placeholder="Текст сообщения пользователю..."
                className="w-full border p-2 rounded-lg text-sm h-20 resize-none"
              />
              <button onClick={sendTg} disabled={sending || !tgText} className="mt-2 w-full py-2 bg-blue-600 text-white rounded-lg text-sm font-medium disabled:opacity-50">Отправить в Telegram</button>
            </div>

            <div className="bg-white rounded-xl shadow p-4">
              <h3 className="font-bold mb-2 flex items-center gap-2"><Bell size={18} className="text-orange-500"/> Отправить Push</h3>
              <input
                value={pushTitle}
                onChange={e => setPushTitle(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void sendPush(); } }}
                placeholder="Заголовок"
                className="w-full border p-2 rounded-lg text-sm mb-2"
              />
              <textarea value={pushBody} onChange={e => setPushBody(e.target.value)} placeholder="Текст уведомления..." className="w-full border p-2 rounded-lg text-sm h-20 resize-none" />
              <button onClick={sendPush} disabled={sending || !pushTitle || !pushBody} className="mt-2 w-full py-2 bg-orange-500 text-white rounded-lg text-sm font-medium disabled:opacity-50">Отправить Push</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
