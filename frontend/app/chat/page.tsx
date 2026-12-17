"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft, Camera, Check, ChevronLeft, Download, FileText, Image as ImageIcon,
  Loader2, MessageCircle, Moon, Palette, Paperclip, Pencil, Plus, RefreshCw,
  Search, Send, Settings, Square, Sun, SwitchCamera, Trash2, Upload, Users, Video, X,
} from "lucide-react";
import { API_URL, apiFetch, getAccessToken, refreshAccessToken } from "../lib/api";
import { useAuth } from "../providers/AuthProvider";

type Attachment = {
  id: string;
  url: string;
  name: string;
  mime: string;
  size: number;
  kind: "image" | "video" | "video_note" | "pdf" | "file";
};

type ChatUser = { id: string; username?: string | null; email?: string | null; display?: string; avatar_url?: string | null };

type Message = {
  id: string;
  conversation_id: string;
  sender: ChatUser;
  content: string;
  created_at: string | null;
  edited_at?: string | null;
  attachments: Attachment[];
};

type Member = ChatUser & { role?: string };

type Conversation = {
  id: string;
  type: "direct" | "group";
  title: string;
  avatar_url?: string | null;
  created_by?: string;
  members: Member[];
  last_message: Message | null;
  unread: number;
  updated_at?: string | null;
};

type ChatSettings = {
  theme: "light" | "dark" | "system";
  accent: string;
  wallpaper: "none" | "dots" | "gradient";
  fontSize: "sm" | "md" | "lg";
  sendOnEnter: boolean;
};

const DEFAULT_SETTINGS: ChatSettings = {
  theme: "light",
  accent: "#2563eb",
  wallpaper: "dots",
  fontSize: "md",
  sendOnEnter: true,
};

const ACCENTS = ["#2563eb", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#ec4899"];

function displayName(user?: ChatUser | null) {
  if (!user) return "Пользователь";
  return user.username || user.email || user.display || user.id;
}

function fileUrl(url: string) {
  if (/^https?:\/\//.test(url)) return url;
  return `${API_URL}${url}`;
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`;
  return `${(bytes / 1024 / 1024).toFixed(1)} МБ`;
}

function formatTime(value?: string | null) {
  if (!value) return "";
  try {
    return new Date(value).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

function formatDate(value?: string | null) {
  if (!value) return "";
  try {
    return new Date(value).toLocaleDateString("ru-RU", { day: "2-digit", month: "short" });
  } catch {
    return "";
  }
}

function formatDuration(seconds: number) {
  const safe = Math.max(0, Math.floor(seconds));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, "0")}`;
}

function isIOSDevice() {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  const iOS = /iPad|iPhone|iPod/.test(ua);
  const iPadOS = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  return iOS || iPadOS;
}

function pickVideoMime(hasAudio = true) {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return "";
  // Safari/iOS надёжно пишет MP4 (H.264/AAC), Android/Chrome — WebM (VP8/VP9 + Opus).
  // Если у потока нет звуковой дорожки, кодек аудио в mimeType указывать нельзя —
  // иначе Chrome на ноутбуке без микрофона принимает настройки, но start() падает.
  const candidates = isIOSDevice()
    ? (hasAudio
        ? ["video/mp4", "video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4;codecs=avc1.4D401E,mp4a.40.2", "video/webm"]
        : ["video/mp4", "video/mp4;codecs=avc1.42E01E", "video/webm"])
    : (hasAudio
        ? ["video/webm;codecs=vp8,opus", "video/webm;codecs=vp9,opus", "video/webm", "video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4"]
        : ["video/webm;codecs=vp8", "video/webm;codecs=vp9", "video/webm", "video/mp4;codecs=avc1.42E01E", "video/mp4"]);
  for (const type of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(type)) return type;
    } catch {}
  }
  return "";
}

function circleErrorMessage(error: any): string {
  const name = error?.name || "";
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") {
    return "Разрешите доступ к камере и микрофону в настройках браузера";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") return "Камера не найдена на этом устройстве";
  if (name === "NotReadableError" || name === "TrackStartError") return "Камера занята другим приложением — закройте его и попробуйте снова";
  if (name === "OverconstrainedError" || name === "ConstraintNotSatisfiedError") return "Камера не поддерживает нужный режим съёмки";
  if (name === "AbortError") return "Камера не успела запуститься — попробуйте ещё раз";
  return error?.message ? `Не удалось включить камеру: ${error.message}` : "Не удалось включить камеру";
}

async function requestCircleStream(facing: "user" | "environment"): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("getUserMedia недоступен: откройте сайт по HTTPS в современном браузере");
  }
  const attempts: MediaStreamConstraints[] = [
    {
      video: { facingMode: facing, width: { ideal: 720 }, height: { ideal: 720 } },
      audio: true,
    },
    { video: { facingMode: facing }, audio: false },
    { video: true, audio: false },
  ];
  let lastError: any = null;
  for (const constraints of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (error: any) {
      lastError = error;
      const name = error?.name || "";
      // Отказ в разрешении не лечится сменой ограничений — не дёргаем пользователя повторно.
      if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") break;
    }
  }
  throw lastError || new Error("Camera unavailable");
}

function adjustColor(hex: string, percent: number) {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return hex;
  const num = parseInt(hex.slice(1), 16);
  const amt = Math.round(2.55 * percent);
  const clamp = (v: number) => Math.max(0, Math.min(255, v));
  const r = clamp((num >> 16) + amt);
  const g = clamp(((num >> 8) & 0x00ff) + amt);
  const b = clamp((num & 0x0000ff) + amt);
  return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
}

function Avatar({
  user,
  name,
  size = 40,
  accent,
  className = "",
}: {
  user?: ChatUser | null;
  name?: string;
  size?: number;
  accent: string;
  className?: string;
}) {
  const label = name || displayName(user);
  const src = user?.avatar_url ? fileUrl(user.avatar_url) : null;
  if (src) {
    return (
      <img
        src={src}
        alt={label}
        width={size}
        height={size}
        loading="lazy"
        className={`rounded-full object-cover shrink-0 shadow-sm ring-2 ring-white/70 ${className}`}
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <div
      className={`rounded-full flex items-center justify-center text-white font-semibold shrink-0 shadow-sm ring-2 ring-white/60 ${className}`}
      style={{
        width: size,
        height: size,
        fontSize: Math.max(11, Math.round(size * 0.4)),
        background: `linear-gradient(135deg, ${adjustColor(accent, 18)}, ${adjustColor(accent, -22)})`,
      }}
    >
      {label.slice(0, 1).toUpperCase()}
    </div>
  );
}

function ConversationAvatar({
  conversation,
  currentUserId,
  accent,
  size = 44,
  label,
}: {
  conversation: Conversation;
  currentUserId?: string;
  accent: string;
  size?: number;
  label?: string;
}) {
  if (conversation.type === "group") {
    if (conversation.avatar_url) {
      return (
        <img
          src={fileUrl(conversation.avatar_url)}
          alt={conversation.title}
          width={size}
          height={size}
          className="rounded-full object-cover shrink-0 shadow-sm ring-2 ring-white/70"
          style={{ width: size, height: size }}
        />
      );
    }
    return (
      <div
        className="rounded-full flex items-center justify-center text-white shrink-0 shadow-sm ring-2 ring-white/60"
        style={{
          width: size,
          height: size,
          background: `linear-gradient(135deg, ${adjustColor(accent, 15)}, #8b5cf6)`,
        }}
      >
        <Users size={Math.round(size * 0.48)} />
      </div>
    );
  }
  const other = conversation.members?.find((m) => m.id !== currentUserId);
  return <Avatar user={other} name={label || conversation.title} size={size} accent={accent} />;
}

async function compressImage(file: File): Promise<File> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = dataUrl;
  });
  const maxSide = 1600;
  const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return file;
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82));
  if (!blob) return file;
  const name = file.name.replace(/\.[^.]+$/, "") + ".jpg";
  return new File([blob], name, { type: "image/jpeg" });
}

export default function ChatPage() {
  const { user, refreshUser } = useAuth();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [typing, setTyping] = useState<string | null>(null);
  const [aliases, setAliases] = useState<Record<string, string>>({});
  const [deleteTarget, setDeleteTarget] = useState<Message | null>(null);
  const [deletingMessage, setDeletingMessage] = useState(false);
  const [aliasModal, setAliasModal] = useState<ChatUser | null>(null);
  const [aliasInput, setAliasInput] = useState("");
  const [groupEditOpen, setGroupEditOpen] = useState(false);
  const [groupTitleEdit, setGroupTitleEdit] = useState("");
  const [groupAvatarUploading, setGroupAvatarUploading] = useState(false);

  const [newChatOpen, setNewChatOpen] = useState(false);
  const [groupOpen, setGroupOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [userSearch, setUserSearch] = useState("");
  const [userResults, setUserResults] = useState<ChatUser[]>([]);
  const [groupTitle, setGroupTitle] = useState("");
  const [groupMembers, setGroupMembers] = useState<string[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);

  const [imagePreview, setImagePreview] = useState<{ file: File; url: string } | null>(null);
  const [viewer, setViewer] = useState<Attachment | null>(null);
  const [settings, setSettings] = useState<ChatSettings>(DEFAULT_SETTINGS);
  const [systemDark, setSystemDark] = useState(false);
  const [toast, setToast] = useState<{ text: string; type: "success" | "error" } | null>(null);

  const [circleOpen, setCircleOpen] = useState(false);
  const [circlePhase, setCirclePhase] = useState<"starting" | "ready" | "recording" | "uploading" | "error">("starting");
  const [circleError, setCircleError] = useState<string | null>(null);
  const [circleSeconds, setCircleSeconds] = useState(0);
  const [circleStream, setCircleStream] = useState<MediaStream | null>(null);
  const [circleFacing, setCircleFacing] = useState<"user" | "environment">("user");
  const [avatarUploading, setAvatarUploading] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const disposedRef = useRef(false);
  const activeIdRef = useRef<string | null>(null);
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settingsReadyRef = useRef(false);
  const settingsSaveRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTypingSentRef = useRef(0);
  const handlerRef = useRef<(event: MessageEvent) => void>(() => {});
  const lastPongRef = useRef(0);
  const retryCountRef = useRef(0);
  const circleVideoRef = useRef<HTMLVideoElement | null>(null);
  const circleStreamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const circleTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const circleSecondsRef = useRef(0);
  const circleFacingRef = useRef<"user" | "environment">("user");
  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const groupAvatarInputRef = useRef<HTMLInputElement | null>(null);
  const circleGalleryInputRef = useRef<HTMLInputElement | null>(null);
  const circleConversationIdRef = useRef<string | null>(null);
  const circleSessionRef = useRef(0);
  const circleClosingRef = useRef(false);

  useEffect(() => { circleFacingRef.current = circleFacing; }, [circleFacing]);

  const showToast = (text: string, type: "success" | "error" = "success") => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 3500);
  };

  useEffect(() => {
    activeIdRef.current = activeId;
  }, [activeId]);

  const isDark = settings.theme === "dark" || (settings.theme === "system" && systemDark);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    setSystemDark(media.matches);
    const handler = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    media.addEventListener("change", handler);
    return () => media.removeEventListener("change", handler);
  }, []);

  const scrollToBottom = useCallback(() => {
    setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 60);
  }, []);

  const loadConversations = useCallback(async () => {
    const res = await apiFetch("/chat/conversations");
    if (!res.ok) return;
    const data: Conversation[] = await res.json();
    setConversations(data);
    setActiveId((prev) => prev || data[0]?.id || null);
  }, []);

  const loadMessages = useCallback(async (conversationId: string) => {
    setLoadingMessages(true);
    const res = await apiFetch(`/chat/conversations/${conversationId}/messages?limit=100`);
    if (res.ok) {
      setMessages(await res.json());
      scrollToBottom();
    }
    setLoadingMessages(false);
  }, [scrollToBottom]);

  const loadSettings = useCallback(async () => {
    const res = await apiFetch("/chat/settings");
    if (res.ok) {
      const data = await res.json();
      setSettings({ ...DEFAULT_SETTINGS, ...(data || {}) });
    }
    settingsReadyRef.current = true;
  }, []);

  const loadAliases = useCallback(async () => {
    const res = await apiFetch("/chat/aliases");
    if (res.ok) {
      const data = await res.json();
      const map: Record<string, string> = {};
      for (const item of data || []) {
        if (item?.target_id && item?.alias) map[item.target_id] = item.alias;
      }
      setAliases(map);
    }
  }, []);

  useEffect(() => {
    loadConversations();
    loadSettings();
    loadAliases();
  }, [loadConversations, loadSettings, loadAliases]);

  const nameFor = useCallback((person?: ChatUser | null) => {
    if (!person) return "Пользователь";
    return aliases[person.id] || displayName(person);
  }, [aliases]);

  const titleFor = useCallback((conversation: Conversation | null) => {
    if (!conversation) return "";
    if (conversation.type === "direct") {
      const other = conversation.members?.find((m) => m.id !== user?.id);
      if (other) return nameFor(other);
    }
    return conversation.title || "Чат";
  }, [nameFor, user?.id]);

  useEffect(() => {
    setTyping(null);
    if (!activeId) return;
    loadMessages(activeId);
    apiFetch(`/chat/conversations/${activeId}/read`, { method: "POST" }).catch(() => {});
    setConversations((prev) => prev.map((c) => (c.id === activeId ? { ...c, unread: 0 } : c)));
  }, [activeId, loadMessages]);

  useEffect(() => {
    if (!settingsReadyRef.current) return;
    if (settingsSaveRef.current) clearTimeout(settingsSaveRef.current);
    settingsSaveRef.current = setTimeout(() => {
      apiFetch("/chat/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings }),
      }).catch(() => {});
    }, 400);
    return () => {
      if (settingsSaveRef.current) clearTimeout(settingsSaveRef.current);
    };
  }, [settings]);

  const updateConversationFromMessage = useCallback((message: Message, incrementUnread: boolean) => {
    setConversations((prev) => {
      const index = prev.findIndex((c) => c.id === message.conversation_id);
      if (index === -1) {
        loadConversations();
        return prev;
      }
      const conversation = prev[index];
      const updated: Conversation = {
        ...conversation,
        last_message: message,
        unread: incrementUnread ? conversation.unread + 1 : 0,
        updated_at: message.created_at,
      };
      return [updated, ...prev.filter((c) => c.id !== conversation.id)];
    });
  }, [loadConversations]);

  const handleSocketMessage = useCallback((event: MessageEvent) => {
    let payload: any;
    try {
      payload = JSON.parse(event.data);
    } catch {
      return;
    }
    lastPongRef.current = Date.now();
    if (payload.type === "new_message" && payload.message) {
      const message: Message = payload.message;
      const isActive = message.conversation_id === activeIdRef.current;
      if (isActive) {
        setMessages((prev) => (prev.some((m) => m.id === message.id) ? prev : [...prev, message]));
        scrollToBottom();
      }
      updateConversationFromMessage(message, !isActive && message.sender?.id !== user?.id);
    } else if (payload.type === "message_updated" && payload.message) {
      const message: Message = payload.message;
      if (message.conversation_id === activeIdRef.current) {
        setMessages((prev) => prev.map((m) => (m.id === message.id ? message : m)));
      }
      setConversations((prev) => prev.map((c) => (
        c.id === message.conversation_id && c.last_message?.id === message.id
          ? { ...c, last_message: message }
          : c
      )));
    } else if (payload.type === "message_deleted" && payload.message_id) {
      const cid = payload.conversation_id;
      if (cid === activeIdRef.current) {
        setMessages((prev) => prev.filter((m) => m.id !== payload.message_id));
      }
      setConversations((prev) => prev.map((c) => (
        c.id === cid && c.last_message?.id === payload.message_id
          ? { ...c, last_message: null }
          : c
      )));
      loadConversations();
    } else if (payload.type === "conversation_updated" && payload.conversation) {
      const conversation: Conversation = payload.conversation;
      setConversations((prev) => prev.map((c) => (c.id === conversation.id ? { ...c, ...conversation } : c)));
    } else if (payload.type === "conversation_created" && payload.conversation) {
      const conversation: Conversation = payload.conversation;
      setConversations((prev) => (
        prev.some((c) => c.id === conversation.id)
          ? prev.map((c) => (c.id === conversation.id ? { ...c, ...conversation } : c))
          : [conversation, ...prev]
      ));
    } else if (payload.type === "avatar_updated" && payload.user_id) {
      const uid = payload.user_id;
      const avatar = payload.avatar_url || null;
      setConversations((prev) => prev.map((c) => ({
        ...c,
        members: (c.members || []).map((m) => (m.id === uid ? { ...m, avatar_url: avatar } : m)),
      })));
      setMessages((prev) => prev.map((m) => (
        m.sender?.id === uid ? { ...m, sender: { ...m.sender, avatar_url: avatar } } : m
      )));
    } else if (payload.type === "typing" && payload.conversation_id === activeIdRef.current) {
      setTyping(payload.user || "Кто-то");
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
      typingTimerRef.current = setTimeout(() => setTyping(null), 2200);
    }
  }, [scrollToBottom, updateConversationFromMessage, user?.id, loadConversations]);

  useEffect(() => {
    handlerRef.current = handleSocketMessage;
  }, [handleSocketMessage]);

  // Стабильное подключение: обработчик читается через ref, поэтому сокет
  // не пересоздаётся при каждом изменении состояния страницы.
  const connectSocket = useCallback(async (forceRefresh = false) => {
    if (disposedRef.current) return;
    if (forceRefresh) await refreshAccessToken();
    const token = getAccessToken();
    if (!token) return;
    const current = wsRef.current;
    if (current && current.readyState <= WebSocket.OPEN) return;

    let socket: WebSocket;
    try {
      const target = new URL(
        `${(API_URL || window.location.origin).replace(/\/$/, "")}/chat/ws?token=${encodeURIComponent(token)}`,
        window.location.href,
      );
      target.protocol = target.protocol === "https:" ? "wss:" : "ws:";
      socket = new WebSocket(target.toString());
    } catch {
      reconnectRef.current = setTimeout(() => connectSocket(), 3000);
      return;
    }
    wsRef.current = socket;
    lastPongRef.current = Date.now();

    socket.onopen = () => {
      retryCountRef.current = 0;
      lastPongRef.current = Date.now();
    };
    socket.onmessage = (event) => handlerRef.current(event);
    socket.onclose = (event) => {
      // Не затираем ссылку на более новое соединение.
      if (wsRef.current === socket) wsRef.current = null;
      if (disposedRef.current || wsRef.current !== null) return;
      retryCountRef.current += 1;
      const backoff = event.code === 1008
        ? 1200
        : Math.min(10000, 1500 * retryCountRef.current);
      reconnectRef.current = setTimeout(() => connectSocket(event.code === 1008), backoff);
    };
    socket.onerror = () => {
      try { socket.close(); } catch {}
    };
  }, []);

  useEffect(() => {
    disposedRef.current = false;
    connectSocket();

    const ping = setInterval(() => {
      const socket = wsRef.current;
      if (!socket || socket.readyState !== WebSocket.OPEN) return;
      // Если сервер давно не отвечал — соединение «залипло», пересоздаём его.
      if (Date.now() - lastPongRef.current > 60000) {
        try { socket.close(); } catch {}
        return;
      }
      socket.send(JSON.stringify({ type: "ping" }));
    }, 20000);

    // Мобильные браузеры засыпают в фоне и теряют сокет — переподключаемся при возврате.
    const resume = () => {
      if (document.visibilityState === "hidden") return;
      const socket = wsRef.current;
      if (!socket || socket.readyState > WebSocket.OPEN) {
        if (reconnectRef.current) clearTimeout(reconnectRef.current);
        connectSocket();
      }
    };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    window.addEventListener("focus", resume);

    return () => {
      disposedRef.current = true;
      clearInterval(ping);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
      window.removeEventListener("focus", resume);
      if (reconnectRef.current) clearTimeout(reconnectRef.current);
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [connectSocket]);

  // Резервная синхронизация: если WebSocket недоступен (прокси, спящий ноутбук,
  // мобильный браузер), подтягиваем сообщения коротким опросом.
  useEffect(() => {
    let ticks = 0;
    const sync = async () => {
      if (document.visibilityState === "hidden") return;
      ticks += 1;
      const socketOpen = wsRef.current?.readyState === WebSocket.OPEN;
      // При живом сокете — редкая сверка (раз в ~24 секунды), без него — каждые 4 секунды.
      if (socketOpen && ticks % 6 !== 0) return;

      await loadConversations();
      const id = activeIdRef.current;
      if (!id) return;
      const res = await apiFetch(`/chat/conversations/${id}/messages?limit=100`);
      if (!res.ok) return;
      const data: Message[] = await res.json();
      if (activeIdRef.current !== id) return;
      // Сервер — источник истины: так удалённые и изменённые сообщения
      // подхватываются даже без WebSocket.
      setMessages(data.slice().sort((a, b) => {
        const at = a.created_at ? Date.parse(a.created_at) : 0;
        const bt = b.created_at ? Date.parse(b.created_at) : 0;
        return at - bt;
      }));
    };
    const interval = setInterval(sync, 4000);
    return () => clearInterval(interval);
  }, [loadConversations]);

  useEffect(() => {
    scrollToBottom();
  }, [messages.length, scrollToBottom]);

  // Камеру привязываем к <video> после того, как модалка отрисовалась.
  useEffect(() => {
    const video = circleVideoRef.current;
    if (video && circleStream) {
      video.srcObject = circleStream;
      video.play().catch(() => {});
    }
  }, [circleStream, circlePhase]);

  useEffect(() => {
    return () => {
      circleSessionRef.current += 1;
      if (circleTimerRef.current) clearInterval(circleTimerRef.current);
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== "inactive") {
        recorder.ondataavailable = null;
        recorder.onstop = null;
        try { recorder.stop(); } catch {}
      }
      circleStreamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  const activeConversation = conversations.find((c) => c.id === activeId) || null;

  const uploadAvatar = async (file: File) => {
    if (!file.type.startsWith("image/")) {
      showToast("Выберите изображение", "error");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      showToast("Аватарка должна быть меньше 5 МБ", "error");
      return;
    }
    setAvatarUploading(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await apiFetch("/chat/avatar", { method: "POST", body: form });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        showToast(data.detail || "Не удалось загрузить аватарку", "error");
        return;
      }
      const data = await res.json();
      const avatar = data.avatar_url || null;
      // Сразу обновляем себя в списке чатов и в сообщениях, не дожидаясь перезагрузки.
      setConversations((prev) => prev.map((c) => ({
        ...c,
        members: (c.members || []).map((m) => (m.id === user?.id ? { ...m, avatar_url: avatar } : m)),
      })));
      setMessages((prev) => prev.map((m) => (
        m.sender?.id === user?.id ? { ...m, sender: { ...m.sender, avatar_url: avatar } } : m
      )));
      await refreshUser();
      showToast("Аватарка обновлена");
    } catch {
      showToast("Нет связи с сервером", "error");
    } finally {
      setAvatarUploading(false);
    }
  };

  const submitMessage = async (content: string, attachmentIds: string[], conversationIdOverride?: string) => {
    const conversationId = conversationIdOverride || activeIdRef.current;
    if (!conversationId) return null;
    const res = await apiFetch(`/chat/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content, attachment_ids: attachmentIds }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      showToast(data.detail || "Не удалось отправить сообщение", "error");
      return null;
    }
    const message: Message = await res.json();
    if (message.conversation_id === activeIdRef.current) {
      setMessages((prev) => (prev.some((m) => m.id === message.id) ? prev : [...prev, message]));
    }
    updateConversationFromMessage(message, false);
    if (message.conversation_id === activeIdRef.current) scrollToBottom();
    return message;
  };

  const sendMessage = async () => {
    if (!activeId) return;
    const content = input.trim();
    if (!content && attachments.length === 0) return;
    setSending(true);
    try {
      const message = await submitMessage(content, attachments.map((a) => a.id));
      if (message) {
        setInput("");
        setAttachments([]);
      }
    } catch {
      showToast("Нет связи с сервером", "error");
    } finally {
      setSending(false);
    }
  };

  const stopCircleTracks = () => {
    circleStreamRef.current?.getTracks().forEach((track) => track.stop());
    circleStreamRef.current = null;
    setCircleStream(null);
  };

  const stopCircleTimer = () => {
    if (circleTimerRef.current) clearInterval(circleTimerRef.current);
    circleTimerRef.current = null;
  };

  const finishCircleRecording = () => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== "recording") return;
    stopCircleTimer();
    try { recorder.stop(); } catch {}
  };

  const closeCircle = () => {
    circleSessionRef.current += 1;
    stopCircleTimer();
    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (recorder && recorder.state !== "inactive") {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      try { recorder.stop(); } catch {}
    }
    stopCircleTracks();
    chunksRef.current = [];
    circleSecondsRef.current = 0;
    setCircleSeconds(0);
    setCirclePhase("starting");
    setCircleError(null);
    setCircleOpen(false);
  };

  const uploadCircle = async (blob: Blob) => {
    const facing = circleFacingRef.current;
    setCirclePhase("uploading");
    setCircleError(null);
    try {
      const baseType = (blob.type || "").split(";")[0].trim().toLowerCase();
      const isMp4 = baseType.includes("mp4");
      const ext = isMp4 ? "mp4" : "webm";
      const mime = baseType.startsWith("video/") ? baseType : "video/webm";
      const file = new File([blob], `video-note-${Date.now()}.${ext}`, { type: mime });
      const form = new FormData();
      form.append("file", file);
      form.append("as_note", "true");
      const res = await apiFetch("/chat/upload", { method: "POST", body: form });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        showToast(data.detail || "Не удалось отправить кружок", "error");
        setCirclePhase("error");
        setCircleError(data.detail || "Не удалось отправить кружок. Попробуйте ещё раз.");
        void facing;
        return;
      }
      const attachment: Attachment = await res.json();
      const convId = circleConversationIdRef.current || activeIdRef.current;
      closeCircle();
      await submitMessage("", [attachment.id], convId || undefined);
    } catch {
      showToast("Не удалось отправить кружок", "error");
      setCirclePhase("error");
      setCircleError("Не удалось отправить кружок. Проверьте соединение и попробуйте снова.");
    }
  };

  const buildCircleRecorder = (session: number, forceDefault = false): MediaRecorder | null => {
    const stream = circleStreamRef.current;
    if (!stream) return null;
    const hasAudio = stream.getAudioTracks().length > 0;
    let rec: MediaRecorder | null = null;

    if (!forceDefault) {
      const mime = pickVideoMime(hasAudio);
      if (mime) {
        try {
          rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 1_200_000 });
        } catch {
          rec = null;
        }
      }
      if (!rec) {
        try { rec = new MediaRecorder(stream); } catch { rec = null; }
      }
    } else {
      // Запасной вариант: настройки по умолчанию, затем самый простой контейнер.
      try { rec = new MediaRecorder(stream); } catch { rec = null; }
      if (!rec) {
        try { rec = new MediaRecorder(stream, { mimeType: hasAudio ? "video/webm" : "video/webm;codecs=vp8" }); } catch { rec = null; }
      }
    }
    if (!rec) return null;

    recorderRef.current = rec;
    rec.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
    };
    rec.onerror = () => {
      if (session !== circleSessionRef.current) return;
      stopCircleTimer();
      stopCircleTracks();
      setCirclePhase("error");
      setCircleError("Ошибка записи видео — попробуйте ещё раз или выберите видео из галереи.");
    };
    rec.onstop = () => {
      if (session !== circleSessionRef.current) return;
      const type = rec?.mimeType || chunksRef.current[0]?.type || pickVideoMime(stream.getAudioTracks().length > 0) || "video/webm";
      const blob = new Blob(chunksRef.current, { type });
      chunksRef.current = [];
      stopCircleTracks();
      stopCircleTimer();
      if (!blob.size) {
        setCirclePhase("error");
        setCircleError("Не удалось записать видео — попробуйте ещё раз.");
        return;
      }
      // Как в Telegram: остановили запись — кружок сразу отправляется.
      void uploadCircle(blob);
    };
    // Если система прервала камеру (звонок, сворачивание), аккуратно завершаем запись.
    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      videoTrack.addEventListener("ended", () => {
        if (session === circleSessionRef.current && recorderRef.current === rec && rec?.state === "recording") {
          finishCircleRecording();
        }
      }, { once: true });
    }
    return rec;
  };

  const startCircleCamera = async (facing: "user" | "environment" = circleFacing) => {
    const session = ++circleSessionRef.current;
    setCircleError(null);
    if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      stopCircleTracks();
      stopCircleTimer();
      setCirclePhase("error");
      setCircleError("Этот браузер не поддерживает запись видео. Выберите готовое видео из галереи.");
      return;
    }
    stopCircleTracks();
    stopCircleTimer();
    const previous = recorderRef.current;
    recorderRef.current = null;
    if (previous && previous.state !== "inactive") {
      previous.ondataavailable = null;
      previous.onstop = null;
      previous.onerror = null;
      try { previous.stop(); } catch {}
    }
    chunksRef.current = [];
    circleSecondsRef.current = 0;
    setCircleSeconds(0);
    setCirclePhase("starting");

    try {
      const stream = await requestCircleStream(facing);
      if (session !== circleSessionRef.current) {
        stream.getTracks().forEach((track) => { try { track.stop(); } catch {} });
        return;
      }
      circleStreamRef.current = stream;
      setCircleStream(stream);

      const recorder = buildCircleRecorder(session);
      if (!recorder) {
        stopCircleTracks();
        setCirclePhase("error");
        setCircleError("Не удалось запустить запись видео. Выберите готовое видео из галереи.");
        return;
      }
      setCirclePhase("ready");
    } catch (error: any) {
      if (session !== circleSessionRef.current) return;
      stopCircleTracks();
      stopCircleTimer();
      setCirclePhase("error");
      setCircleError(circleErrorMessage(error));
    }
  };

  const startCircleRecording = () => {
    if (circlePhase !== "ready") return;
    const session = circleSessionRef.current;
    chunksRef.current = [];
    circleSecondsRef.current = 0;
    setCircleSeconds(0);
    setCircleError(null);
    stopCircleTimer();

    let started = false;
    const current = recorderRef.current;
    if (current && current.state === "inactive") {
      try {
        current.start();
        started = true;
      } catch {
        started = false;
      }
    }
    if (!started) {
      // Если выбранный mimeType не подошёл (частый случай на ноутбуках без микрофона
      // или с нестандартным кодеком) — пересоздаём рекордер с настройками браузера по умолчанию.
      try {
        if (current && current.state !== "inactive") {
          current.onstop = null;
          current.onerror = null;
          current.ondataavailable = null;
          current.stop();
        }
      } catch {}
      const retry = buildCircleRecorder(session, true);
      if (retry) {
        try {
          retry.start();
          started = true;
        } catch {
          started = false;
        }
      }
    }

    if (!started) {
      setCircleError("Не удалось начать запись. Разрешите доступ к камере/микрофону или выберите видео из галереи.");
      return;
    }

    setCirclePhase("recording");
    circleTimerRef.current = setInterval(() => {
      circleSecondsRef.current += 1;
      setCircleSeconds(circleSecondsRef.current);
      if (circleSecondsRef.current >= 60) finishCircleRecording();
    }, 1000);
  };

  const pickCircleVideo = async (file: File | null) => {
    if (!file) return;
    if (!file.type.startsWith("video/")) {
      showToast("Выберите видеофайл", "error");
      return;
    }
    if (file.size > 50 * 1024 * 1024) {
      showToast("Видео должно быть меньше 50 МБ", "error");
      return;
    }
    setCirclePhase("uploading");
    setCircleError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("as_note", "true");
      const res = await apiFetch("/chat/upload", { method: "POST", body: form });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setCirclePhase("error");
        setCircleError(data.detail || "Не удалось загрузить видео");
        return;
      }
      const attachment: Attachment = await res.json();
      const convId = circleConversationIdRef.current || activeIdRef.current;
      closeCircle();
      await submitMessage("", [attachment.id], convId || undefined);
    } catch {
      setCirclePhase("error");
      setCircleError("Не удалось загрузить видео. Проверьте соединение.");
    }
  };

  const openCircle = () => {
    if (!activeIdRef.current) return;
    circleConversationIdRef.current = activeIdRef.current;
    setCircleError(null);
    setCirclePhase("starting");
    setCircleOpen(true);
    void startCircleCamera(circleFacingRef.current);
  };

  const flipCircleCamera = () => {
    if (circlePhase !== "ready") return;
    const next = circleFacingRef.current === "user" ? "environment" : "user";
    setCircleFacing(next);
    circleFacingRef.current = next;
    void startCircleCamera(next);
  };

  const saveEdit = async (messageId: string) => {
    const content = editText.trim();
    if (!content) return;
    const original = messages.find((m) => m.id === messageId)?.content ?? "";
    // Если текст не поменялся — просто закрываем редактор, сообщение не станет «изменено».
    if (content === original.trim()) {
      setEditingId(null);
      setEditText("");
      return;
    }
    const res = await apiFetch(`/chat/messages/${messageId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
    });
    if (res.ok) {
      const updated: Message = await res.json();
      setMessages((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
      setEditingId(null);
      setEditText("");
    } else {
      showToast("Не удалось изменить сообщение", "error");
    }
  };

  const deleteMessage = async () => {
    if (!deleteTarget || deletingMessage) return;
    setDeletingMessage(true);
    const target = deleteTarget;
    try {
      const res = await apiFetch(`/chat/messages/${target.id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        showToast(data.detail || "Не удалось удалить сообщение", "error");
        return;
      }
      setMessages((prev) => prev.filter((m) => m.id !== target.id));
      setConversations((prev) => prev.map((c) => (
        c.id === target.conversation_id && c.last_message?.id === target.id
          ? { ...c, last_message: null }
          : c
      )));
      setDeleteTarget(null);
      showToast("Сообщение удалено");
      loadConversations();
    } catch {
      showToast("Нет связи с сервером", "error");
    } finally {
      setDeletingMessage(false);
    }
  };

  const openAliasModal = (target: ChatUser) => {
    setAliasModal(target);
    setAliasInput(aliases[target.id] || "");
  };

  const saveAlias = async () => {
    if (!aliasModal) return;
    const target = aliasModal;
    const alias = aliasInput.trim();
    if (!alias) {
      await resetAlias();
      return;
    }
    const res = await apiFetch(`/chat/aliases/${target.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ alias }),
    });
    if (res.ok) {
      setAliases((prev) => ({ ...prev, [target.id]: alias }));
      setAliasModal(null);
      showToast("Имя собеседника сохранено");
    } else {
      const data = await res.json().catch(() => ({}));
      showToast(data.detail || "Не удалось сохранить имя", "error");
    }
  };

  const resetAlias = async () => {
    if (!aliasModal) return;
    const target = aliasModal;
    const res = await apiFetch(`/chat/aliases/${target.id}`, { method: "DELETE" });
    if (res.ok) {
      setAliases((prev) => {
        const next = { ...prev };
        delete next[target.id];
        return next;
      });
      setAliasModal(null);
      showToast("Имя собеседника сброшено");
    } else {
      showToast("Не удалось сбросить имя", "error");
    }
  };

  const saveGroupTitle = async () => {
    const conv = activeConversation;
    if (!conv || conv.type !== "group") return;
    const title = groupTitleEdit.trim();
    if (!title) {
      showToast("Название группы не может быть пустым", "error");
      return;
    }
    if (title === conv.title) {
      setGroupEditOpen(false);
      return;
    }
    const res = await apiFetch(`/chat/conversations/${conv.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title }),
    });
    if (res.ok) {
      const updated: Conversation = await res.json();
      setConversations((prev) => prev.map((c) => (c.id === updated.id ? { ...c, ...updated } : c)));
      setGroupEditOpen(false);
      showToast("Название группы обновлено");
    } else {
      const data = await res.json().catch(() => ({}));
      showToast(data.detail || "Не удалось изменить название", "error");
    }
  };

  const uploadGroupAvatar = async (file: File) => {
    const conv = activeConversation;
    if (!conv || conv.type !== "group") return;
    if (!file.type.startsWith("image/")) {
      showToast("Выберите изображение", "error");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      showToast("Аватарка должна быть меньше 5 МБ", "error");
      return;
    }
    setGroupAvatarUploading(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await apiFetch(`/chat/conversations/${conv.id}/avatar`, { method: "POST", body: form });
      if (res.ok) {
        const updated: Conversation = await res.json();
        setConversations((prev) => prev.map((c) => (c.id === updated.id ? { ...c, ...updated } : c)));
        showToast("Аватарка группы обновлена");
      } else {
        const data = await res.json().catch(() => ({}));
        showToast(data.detail || "Не удалось загрузить аватарку", "error");
      }
    } catch {
      showToast("Нет связи с сервером", "error");
    } finally {
      setGroupAvatarUploading(false);
    }
  };

  const uploadFile = async (file: File) => {
    setUploading(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await apiFetch("/chat/upload", { method: "POST", body: form });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        showToast(data.detail || "Не удалось загрузить файл", "error");
        return;
      }
      const attachment: Attachment = await res.json();
      setAttachments((prev) => [...prev, attachment]);
    } catch {
      showToast("Не удалось загрузить файл", "error");
    } finally {
      setUploading(false);
    }
  };

  const onPickFile = async (file: File | null) => {
    if (!file) return;
    if (file.type.startsWith("image/")) {
      setImagePreview({ file, url: URL.createObjectURL(file) });
      return;
    }
    await uploadFile(file);
  };

  const confirmImage = async (compressed: boolean) => {
    if (!imagePreview) return;
    const file = compressed ? await compressImage(imagePreview.file) : imagePreview.file;
    URL.revokeObjectURL(imagePreview.url);
    setImagePreview(null);
    await uploadFile(file);
  };

  const searchUsers = async (query: string) => {
    setSearchLoading(true);
    const res = await apiFetch(`/chat/users?q=${encodeURIComponent(query)}`);
    if (res.ok) setUserResults(await res.json());
    setSearchLoading(false);
  };

  const openNewChat = () => {
    setNewChatOpen(true);
    setUserSearch("");
    searchUsers("");
  };

  const openGroup = () => {
    setGroupOpen(true);
    setGroupTitle("");
    setGroupMembers([]);
    setUserSearch("");
    searchUsers("");
  };

  const startDirect = async (target: ChatUser) => {
    const res = await apiFetch("/chat/conversations/direct", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: target.id }),
    });
    if (res.ok) {
      const conversation: Conversation = await res.json();
      setConversations((prev) => (
        prev.some((c) => c.id === conversation.id) ? prev : [conversation, ...prev]
      ));
      setActiveId(conversation.id);
      setNewChatOpen(false);
    } else {
      const data = await res.json().catch(() => ({}));
      showToast(data.detail || "Не удалось создать чат", "error");
    }
  };

  const createGroup = async () => {
    if (!groupTitle.trim()) return showToast("Введите название группы", "error");
    const res = await apiFetch("/chat/conversations/group", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: groupTitle, member_ids: groupMembers }),
    });
    if (res.ok) {
      const conversation: Conversation = await res.json();
      setConversations((prev) => (
        prev.some((c) => c.id === conversation.id) ? prev : [conversation, ...prev]
      ));
      setActiveId(conversation.id);
      setGroupOpen(false);
    } else {
      const data = await res.json().catch(() => ({}));
      showToast(data.detail || "Не удалось создать группу", "error");
    }
  };

  const notifyTyping = () => {
    if (!activeId) return;
    const now = Date.now();
    if (now - lastTypingSentRef.current < 1200) return;
    lastTypingSentRef.current = now;
    const socket = wsRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "typing", conversation_id: activeId }));
    }
  };

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && settings.sendOnEnter) {
      event.preventDefault();
      sendMessage();
    }
  };

  const fontSize = settings.fontSize === "sm" ? 13 : settings.fontSize === "lg" ? 17 : 15;
  const pageBackground = isDark ? "#0b1220" : "#eef2f7";
  const panelBackground = isDark ? "#111827" : "#ffffff";
  const borderColor = isDark ? "#1f2937" : "#e5e7eb";
  const mutedText = isDark ? "#94a3b8" : "#64748b";
  const ownBubble = settings.accent;
  const otherBubble = isDark ? "#1f2937" : "#ffffff";
  const wallpaperStyle = useMemo(() => {
    if (settings.wallpaper === "dots") {
      const dot = isDark ? "rgba(148,163,184,0.14)" : "rgba(100,116,139,0.16)";
      return { backgroundImage: `radial-gradient(circle, ${dot} 1px, transparent 1px)`, backgroundSize: "18px 18px" };
    }
    if (settings.wallpaper === "gradient") {
      return {
        backgroundImage: isDark
          ? "linear-gradient(135deg, #0b1220 0%, #1e1b4b 50%, #0f172a 100%)"
          : "linear-gradient(135deg, #eff6ff 0%, #faf5ff 50%, #ecfeff 100%)",
      };
    }
    return {};
  }, [settings.wallpaper, isDark]);

  return (
    <div className="h-[100dvh] w-full flex overflow-hidden" style={{ background: pageBackground, color: isDark ? "#e5e7eb" : "#0f172a" }}>
      {toast && (
        <div className={`tg-toast fixed top-3 left-3 right-3 sm:left-auto sm:right-4 z-[300] px-4 py-2.5 rounded-2xl shadow-lg text-white text-sm text-center sm:text-left ${toast.type === "success" ? "bg-emerald-600" : "bg-red-600"}`}>
          {toast.text}
        </div>
      )}

      <aside
        className={`${activeId ? "hidden md:flex" : "flex"} w-full md:w-[360px] shrink-0 flex-col border-r`}
        style={{ background: panelBackground, borderColor }}
      >
        <div className="px-4 py-3 flex items-center gap-2 border-b" style={{ borderColor }}>
          <Link href="/" className="p-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10" title="На главную">
            <ArrowLeft size={20} />
          </Link>
          <div className="font-bold text-lg flex-1">Чаты</div>
          <button onClick={openGroup} className="p-2 rounded-xl hover:bg-black/5" title="Создать группу">
            <Users size={20} />
          </button>
          <button onClick={openNewChat} className="p-2 rounded-xl hover:bg-black/5" title="Новый чат">
            <Plus size={20} />
          </button>
          <button onClick={() => setSettingsOpen(true)} className="p-2 rounded-xl hover:bg-black/5" title="Оформление">
            <Settings size={20} />
          </button>
        </div>

        <div className="p-3">
          <div className="flex items-center gap-2 rounded-xl px-3 py-2" style={{ background: isDark ? "#0f172a" : "#f1f5f9" }}>
            <Search size={16} style={{ color: mutedText }} />
            <input
              value={userSearch}
              onChange={(event) => { setUserSearch(event.target.value); searchUsers(event.target.value); }}
              placeholder="Поиск пользователей"
              className="bg-transparent outline-none text-sm flex-1"
              style={{ color: isDark ? "#e5e7eb" : "#0f172a" }}
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          {userSearch.trim() && (
            <div className="px-3 pb-2">
              <div className="text-[11px] uppercase tracking-wide px-2 mb-1" style={{ color: mutedText }}>Пользователи</div>
              {searchLoading && <div className="p-2 text-sm" style={{ color: mutedText }}>Ищем...</div>}
              {!searchLoading && userResults.length === 0 && (
                <div className="p-2 text-sm" style={{ color: mutedText }}>Никого не нашли</div>
              )}
              {userResults.map((u) => (
                <button
                  key={u.id}
                  onClick={() => startDirect(u)}
                  className="w-full flex items-center gap-3 p-2 rounded-xl text-left hover:bg-black/5"
                >
                  <Avatar user={u} size={36} accent={settings.accent} />
                  <div className="min-w-0">
                    <div className="text-sm font-medium truncate">{displayName(u)}</div>
                    {u.email && u.username && <div className="text-xs truncate" style={{ color: mutedText }}>{u.email}</div>}
                  </div>
                </button>
              ))}
            </div>
          )}

          {conversations.length === 0 && !userSearch.trim() && (
            <div className="p-6 text-center text-sm" style={{ color: mutedText }}>
              Пока нет чатов. Нажмите «+», чтобы начать переписку.
            </div>
          )}

          {conversations.map((conversation) => {
            const active = conversation.id === activeId;
            const last = conversation.last_message;
            const preview = last
              ? (last.content || (last.attachments.length
                ? last.attachments[0].kind === "video_note"
                  ? "🎥 Видеокружок"
                  : `📎 ${last.attachments[0].name}`
                : "Сообщение"))
              : "Нет сообщений";
            return (
              <button
                key={conversation.id}
                onClick={() => setActiveId(conversation.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 text-left transition-colors ${active ? "bg-blue-500/10" : "hover:bg-black/5"}`}
              >
                <ConversationAvatar conversation={conversation} currentUserId={user?.id} accent={settings.accent} size={46} label={titleFor(conversation)} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <div className="font-semibold text-sm truncate flex-1">{titleFor(conversation)}</div>
                    <div className="text-[11px] shrink-0" style={{ color: mutedText }}>{formatDate(last?.created_at)}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="text-xs truncate flex-1" style={{ color: mutedText }}>{preview}</div>
                    {conversation.unread > 0 && (
                      <span className="text-[10px] font-bold text-white rounded-full min-w-5 h-5 px-1.5 flex items-center justify-center" style={{ background: settings.accent }}>
                        {conversation.unread}
                      </span>
                    )}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      <section className={`${activeId ? "flex" : "hidden md:flex"} flex-1 flex-col min-w-0`} style={wallpaperStyle}>
        {activeConversation ? (
          <>
            <header className="px-3 md:px-5 py-3 border-b flex items-center gap-3 shrink-0" style={{ background: panelBackground, borderColor }}>
              <button onClick={() => setActiveId(null)} className="md:hidden p-2 rounded-xl hover:bg-black/5">
                <ChevronLeft size={20} />
              </button>
              <ConversationAvatar conversation={activeConversation} currentUserId={user?.id} accent={settings.accent} size={40} label={titleFor(activeConversation)} />
              <div className="min-w-0 flex-1">
                <div className="font-semibold truncate">{titleFor(activeConversation)}</div>
                <div className="text-xs truncate" style={{ color: mutedText }}>
                  {typing ? `${typing} печатает...` : activeConversation.type === "group"
                    ? `${activeConversation.members.length} участников`
                    : "личный чат"}
                </div>
              </div>
              {activeConversation.type === "direct" ? (
                <button
                  type="button"
                  onClick={() => {
                    const other = activeConversation.members?.find((m) => m.id !== user?.id);
                    if (other) openAliasModal(other);
                  }}
                  className="p-2 rounded-xl hover:bg-black/5 shrink-0"
                  title="Изменить имя собеседника (видно только вам)"
                >
                  <Pencil size={17} />
                </button>
              ) : activeConversation.created_by === user?.id ? (
                <button
                  type="button"
                  onClick={() => { setGroupTitleEdit(activeConversation.title); setGroupEditOpen(true); }}
                  className="p-2 rounded-xl hover:bg-black/5 shrink-0"
                  title="Настройки группы"
                >
                  <Pencil size={17} />
                </button>
              ) : null}
            </header>

            <div className="flex-1 overflow-y-auto px-3 md:px-6 py-4" style={{ fontSize }}>
              {loadingMessages && (
                <div className="flex justify-center py-10" style={{ color: mutedText }}>
                  <Loader2 className="animate-spin" />
                </div>
              )}
              {!loadingMessages && messages.length === 0 && (
                <div className="text-center py-16 text-sm" style={{ color: mutedText }}>
                  <MessageCircle className="mx-auto mb-2" size={28} />
                  Здесь пока пусто. Напишите первое сообщение.
                </div>
              )}

              {messages.map((message, index) => {
                const own = message.sender.id === user?.id;
                const onlyNote = !message.content
                  && message.attachments.length === 1
                  && message.attachments[0].kind === "video_note"
                  && editingId !== message.id;
                const showSender = activeConversation.type === "group" && !own &&
                  (index === 0 || messages[index - 1].sender.id !== message.sender.id);
                return (
                  <div key={message.id} className={`flex mb-2 items-end gap-2 ${own ? "justify-end" : "justify-start"}`}>
                    {showSender && <Avatar user={message.sender} size={28} accent={settings.accent} className="mb-1 tg-pop" />}
                    <div className={`max-w-[86%] md:max-w-[70%] rounded-2xl tg-bubble ${onlyNote ? "px-1 py-1" : "px-3.5 py-2 shadow-sm"} ${own ? "rounded-br-md" : "rounded-bl-md"}`} style={{ background: onlyNote ? "transparent" : own ? ownBubble : otherBubble, color: onlyNote ? (isDark ? "#e5e7eb" : "#374151") : own ? "#fff" : (isDark ? "#e5e7eb" : "#0f172a") }}>
                      {showSender && (
                        <div className="text-xs font-semibold mb-1" style={{ color: settings.accent }}>
                          {nameFor(message.sender)}
                        </div>
                      )}

                      {message.attachments.map((attachment) => (
                        <div key={attachment.id} className="mb-1.5">
                          {attachment.kind === "image" ? (
                            <button onClick={() => setViewer(attachment)} className="block">
                              <img
                                src={fileUrl(attachment.url)}
                                alt={attachment.name}
                                className="rounded-xl max-h-72 w-auto object-cover"
                                loading="lazy"
                              />
                            </button>
                          ) : attachment.kind === "video_note" ? (
                            <button onClick={() => setViewer(attachment)} className="relative block" title="Открыть видеокружок">
                              <video
                                src={fileUrl(attachment.url)}
                                className="tg-circle w-40 h-40 md:w-48 md:h-48 object-cover bg-black ring-2 ring-black/10 pointer-events-none"
                                autoPlay
                                muted
                                loop
                                playsInline
                                preload="metadata"
                              />
                              <span className="absolute bottom-2 right-2 w-6 h-6 rounded-full bg-black/60 text-white flex items-center justify-center">
                                <Video size={13} />
                              </span>
                            </button>
                          ) : (
                            <button
                              onClick={() => setViewer(attachment)}
                              className={`flex items-center gap-2 rounded-xl px-3 py-2 text-left w-full ${own ? "bg-white/15" : "bg-black/5"}`}
                            >
                              {attachment.kind === "pdf" ? <FileText size={22} /> : attachment.kind === "video" ? <Video size={22} /> : <Paperclip size={22} />}
                              <div className="min-w-0">
                                <div className="text-sm font-medium truncate max-w-[220px]">{attachment.name}</div>
                                <div className="text-[11px] opacity-70">
                                  {formatSize(attachment.size)} · {attachment.kind === "pdf" ? "PDF" : attachment.kind === "video" ? "видео" : "файл"}
                                </div>
                              </div>
                            </button>
                          )}
                        </div>
                      ))}

                      {editingId === message.id ? (
                        <div className="min-w-[200px]">
                          <textarea
                            value={editText}
                            onChange={(event) => setEditText(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter" && !event.shiftKey) {
                                event.preventDefault();
                                saveEdit(message.id);
                              } else if (event.key === "Escape") {
                                setEditingId(null);
                                setEditText("");
                              }
                            }}
                            className="w-full rounded-xl p-2 text-sm text-gray-900 bg-white/90 outline-none resize-none"
                            rows={2}
                            autoFocus
                          />
                          <div className="flex justify-end gap-2 mt-1">
                            <button onClick={() => { setEditingId(null); setEditText(""); }} className="text-xs opacity-80">Отмена</button>
                            <button onClick={() => saveEdit(message.id)} className="text-xs font-semibold flex items-center gap-1">
                              <Check size={14} /> Сохранить
                            </button>
                          </div>
                        </div>
                      ) : (
                        message.content && <div className="whitespace-pre-wrap break-words">{message.content}</div>
                      )}

                      <div className={`flex items-center gap-2 mt-1 ${own ? "justify-end" : "justify-start"}`}>
                        {message.edited_at && <span className="text-[10px] opacity-60">изменено</span>}
                        <span className="text-[10px] opacity-60">{formatTime(message.created_at)}</span>
                        {own && editingId !== message.id && (
                          <>
                            <button
                              onClick={() => { setEditingId(message.id); setEditText(message.content); }}
                              className="opacity-60 hover:opacity-100"
                              title="Редактировать"
                            >
                              <Pencil size={12} />
                            </button>
                            <button
                              onClick={() => setDeleteTarget(message)}
                              className="opacity-60 hover:opacity-100 hover:text-red-500"
                              title="Удалить сообщение"
                            >
                              <Trash2 size={12} />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
              <div ref={bottomRef} />
            </div>

            <div className="px-3 pt-3 pb-3 md:p-4 border-t shrink-0" style={{ background: panelBackground, borderColor, paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 12px)" }}>
              {attachments.length > 0 && (
                <div className="flex flex-wrap gap-2 mb-2">
                  {attachments.map((attachment) => (
                    <div key={attachment.id} className="flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-xs" style={{ background: isDark ? "#1f2937" : "#f1f5f9" }}>
                      {attachment.kind === "image" ? <ImageIcon size={14} /> : attachment.kind === "video_note" || attachment.kind === "video" ? <Video size={14} /> : <Paperclip size={14} />}
                      <span className="max-w-[180px] truncate">{attachment.kind === "video_note" ? "Видеокружок" : attachment.name}</span>
                      <button onClick={() => setAttachments((prev) => prev.filter((a) => a.id !== attachment.id))} className="opacity-60 hover:opacity-100">
                        <X size={13} />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex items-end gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  className="hidden"
                  onChange={(event) => { onPickFile(event.target.files?.[0] || null); event.target.value = ""; }}
                />
                <button
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploading}
                  className="p-2.5 rounded-xl hover:bg-black/5 disabled:opacity-50"
                  title="Прикрепить файл"
                >
                  {uploading ? <Loader2 size={20} className="animate-spin" /> : <Paperclip size={20} />}
                </button>
                <button
                  onClick={openCircle}
                  disabled={!activeId}
                  className="p-2.5 rounded-xl hover:bg-black/5 disabled:opacity-50"
                  title="Записать видеокружок"
                >
                  <Video size={20} />
                </button>
                <textarea
                  value={input}
                  onChange={(event) => { setInput(event.target.value); notifyTyping(); }}
                  onKeyDown={onInputKeyDown}
                  placeholder="Написать сообщение..."
                  rows={1}
                  className="flex-1 rounded-2xl px-4 py-2.5 outline-none resize-none max-h-32 text-base sm:text-sm"
                  style={{ background: isDark ? "#0f172a" : "#f1f5f9", color: isDark ? "#e5e7eb" : "#0f172a" }}
                />
                <button
                  onClick={sendMessage}
                  disabled={sending || (!input.trim() && attachments.length === 0)}
                  className="p-2.5 rounded-xl text-white disabled:opacity-40"
                  style={{ background: settings.accent }}
                  title="Отправить"
                >
                  {sending ? <Loader2 size={20} className="animate-spin" /> : <Send size={20} />}
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="flex-1 flex items-center justify-center text-sm" style={{ color: mutedText }}>
            <div className="text-center">
              <MessageCircle className="mx-auto mb-3" size={36} />
              Выберите чат или начните новый
            </div>
          </div>
        )}
      </section>

      {newChatOpen && (
        <div className="tg-overlay fixed inset-0 z-[200] bg-black/50 flex items-end sm:items-center justify-center sm:p-4" onClick={() => setNewChatOpen(false)}>
          <div className="tg-mobile-sheet w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-t-3xl sm:rounded-2xl p-4 pb-6 sm:pb-4 shadow-2xl" style={{ background: panelBackground }} onClick={(event) => event.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-bold text-lg">Новый чат</h3>
              <button onClick={() => setNewChatOpen(false)}><X size={20} /></button>
            </div>
            <input
              value={userSearch}
              onChange={(event) => { setUserSearch(event.target.value); searchUsers(event.target.value); }}
              onKeyDown={(event) => { if (event.key === "Enter" && userResults[0]) { event.preventDefault(); startDirect(userResults[0]); } }}
              placeholder="Имя пользователя или email"
              className="w-full rounded-xl px-3 py-2.5 text-sm outline-none mb-3"
              style={{ background: isDark ? "#0f172a" : "#f1f5f9" }}
              autoFocus
            />
            <div className="max-h-80 overflow-y-auto">
              {userResults.map((u) => (
                <button key={u.id} onClick={() => startDirect(u)} className="w-full flex items-center gap-3 p-2.5 rounded-xl text-left hover:bg-black/5">
                  <Avatar user={u} size={36} accent={settings.accent} />
                  <div>
                    <div className="text-sm font-medium">{displayName(u)}</div>
                    {u.email && <div className="text-xs" style={{ color: mutedText }}>{u.email}</div>}
                  </div>
                </button>
              ))}
              {!searchLoading && userResults.length === 0 && <div className="text-sm p-4 text-center" style={{ color: mutedText }}>Пользователи не найдены</div>}
            </div>
          </div>
        </div>
      )}

      {groupOpen && (
        <div className="tg-overlay fixed inset-0 z-[200] bg-black/50 flex items-end sm:items-center justify-center sm:p-4" onClick={() => setGroupOpen(false)}>
          <div className="tg-mobile-sheet w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-t-3xl sm:rounded-2xl p-4 pb-6 sm:pb-4 shadow-2xl" style={{ background: panelBackground }} onClick={(event) => event.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-bold text-lg">Новая группа</h3>
              <button onClick={() => setGroupOpen(false)}><X size={20} /></button>
            </div>
            <input
              value={groupTitle}
              onChange={(event) => setGroupTitle(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); createGroup(); } }}
              placeholder="Название группы"
              className="w-full rounded-xl px-3 py-2.5 text-sm outline-none mb-2"
              style={{ background: isDark ? "#0f172a" : "#f1f5f9" }}
              autoFocus
            />
            <input
              value={userSearch}
              onChange={(event) => { setUserSearch(event.target.value); searchUsers(event.target.value); }}
              placeholder="Найти участников"
              className="w-full rounded-xl px-3 py-2.5 text-sm outline-none mb-2"
              style={{ background: isDark ? "#0f172a" : "#f1f5f9" }}
            />
            <div className="max-h-64 overflow-y-auto mb-3">
              {userResults.map((u) => {
                const checked = groupMembers.includes(u.id);
                return (
                  <button
                    key={u.id}
                    onClick={() => setGroupMembers((prev) => checked ? prev.filter((id) => id !== u.id) : [...prev, u.id])}
                    className="w-full flex items-center gap-3 p-2.5 rounded-xl text-left hover:bg-black/5"
                  >
                    <div className={`w-5 h-5 rounded-md border flex items-center justify-center ${checked ? "text-white" : ""}`} style={{ background: checked ? settings.accent : "transparent", borderColor }}>
                      {checked && <Check size={13} />}
                    </div>
                    <Avatar user={u} size={30} accent={settings.accent} />
                    <div className="text-sm">{displayName(u)}</div>
                  </button>
                );
              })}
            </div>
            <button onClick={createGroup} className="w-full py-2.5 rounded-xl text-white font-medium" style={{ background: settings.accent }}>
              Создать группу
            </button>
          </div>
        </div>
      )}

      <input
        ref={avatarInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0] || null;
          event.target.value = "";
          if (file) void uploadAvatar(file);
        }}
      />
      <input
        ref={groupAvatarInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0] || null;
          event.target.value = "";
          if (file) void uploadGroupAvatar(file);
        }}
      />

      {settingsOpen && (
        <div className="tg-overlay fixed inset-0 z-[200] bg-black/50 flex items-end sm:items-center justify-center sm:p-4" onClick={() => setSettingsOpen(false)}>
          <div className="tg-mobile-sheet w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-t-3xl sm:rounded-2xl p-5 pb-7 sm:pb-5 shadow-2xl" style={{ background: panelBackground }} onClick={(event) => event.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-bold text-lg flex items-center gap-2"><Palette size={18} /> Оформление чата</h3>
              <button onClick={() => setSettingsOpen(false)}><X size={20} /></button>
            </div>

            <div className="space-y-4 text-sm">
              <div>
                <div className="font-medium mb-2">Профиль</div>
                <div className="flex items-center gap-3">
                  <Avatar user={user as ChatUser | null} size={56} accent={settings.accent} />
                  <div className="min-w-0 flex-1">
                    <div className="font-medium truncate">{displayName(user as ChatUser | null)}</div>
                    <div className="text-xs truncate" style={{ color: mutedText }}>Аватарка видна в чатах и поиске</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => avatarInputRef.current?.click()}
                    disabled={avatarUploading}
                    className="px-3 py-2 rounded-xl text-white text-xs font-medium disabled:opacity-50 shrink-0"
                    style={{ background: settings.accent }}
                  >
                    {avatarUploading ? "Загрузка…" : "Изменить"}
                  </button>
                </div>
              </div>

              <div>
                <div className="font-medium mb-2">Тема</div>
                <div className="flex gap-2">
                  {[
                    { value: "light", label: "Светлая", icon: <Sun size={16} /> },
                    { value: "dark", label: "Тёмная", icon: <Moon size={16} /> },
                    { value: "system", label: "Системная", icon: <Settings size={16} /> },
                  ].map((option) => (
                    <button
                      key={option.value}
                      onClick={() => setSettings({ ...settings, theme: option.value as ChatSettings["theme"] })}
                      className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl border ${settings.theme === option.value ? "font-semibold" : ""}`}
                      style={{ borderColor: settings.theme === option.value ? settings.accent : borderColor }}
                    >
                      {option.icon} {option.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="font-medium mb-2">Акцентный цвет</div>
                <div className="flex gap-2 flex-wrap">
                  {ACCENTS.map((color) => (
                    <button
                      key={color}
                      onClick={() => setSettings({ ...settings, accent: color })}
                      className="w-8 h-8 rounded-full flex items-center justify-center"
                      style={{ background: color }}
                      title={color}
                    >
                      {settings.accent === color && <Check size={16} className="text-white" />}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="font-medium mb-2">Фон чата</div>
                <div className="flex gap-2">
                  {[
                    { value: "none", label: "Без фона" },
                    { value: "dots", label: "Точки" },
                    { value: "gradient", label: "Градиент" },
                  ].map((option) => (
                    <button
                      key={option.value}
                      onClick={() => setSettings({ ...settings, wallpaper: option.value as ChatSettings["wallpaper"] })}
                      className={`flex-1 py-2 rounded-xl border ${settings.wallpaper === option.value ? "font-semibold" : ""}`}
                      style={{ borderColor: settings.wallpaper === option.value ? settings.accent : borderColor }}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="font-medium mb-2">Размер шрифта</div>
                <div className="flex gap-2">
                  {[
                    { value: "sm", label: "Мелкий" },
                    { value: "md", label: "Обычный" },
                    { value: "lg", label: "Крупный" },
                  ].map((option) => (
                    <button
                      key={option.value}
                      onClick={() => setSettings({ ...settings, fontSize: option.value as ChatSettings["fontSize"] })}
                      className={`flex-1 py-2 rounded-xl border ${settings.fontSize === option.value ? "font-semibold" : ""}`}
                      style={{ borderColor: settings.fontSize === option.value ? settings.accent : borderColor }}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <span className="font-medium">Отправлять по Enter</span>
                <input
                  type="checkbox"
                  checked={settings.sendOnEnter}
                  onChange={(event) => setSettings({ ...settings, sendOnEnter: event.target.checked })}
                  className="w-4 h-4"
                />
              </label>
            </div>
          </div>
        </div>
      )}

      {imagePreview && (
        <div className="fixed inset-0 z-[250] bg-black/70 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl p-4 max-w-md w-full shadow-2xl">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-bold text-gray-900">Отправить фото</h3>
              <button onClick={() => { URL.revokeObjectURL(imagePreview.url); setImagePreview(null); }} className="text-gray-500"><X size={20} /></button>
            </div>
            <img src={imagePreview.url} alt="preview" className="rounded-xl max-h-[50vh] w-full object-contain bg-gray-100" />
            <p className="text-xs text-gray-500 mt-2">Сжатое фото отправится быстрее и займёт меньше места. Файлом — без потери качества.</p>
            <div className="flex gap-2 mt-4">
              <button onClick={() => confirmImage(true)} className="flex-1 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-medium">Сжать и отправить</button>
              <button onClick={() => confirmImage(false)} className="flex-1 py-2.5 rounded-xl border border-gray-300 text-sm font-medium text-gray-700">Отправить файлом</button>
            </div>
          </div>
        </div>
      )}

      {circleOpen && (
        <div className="fixed inset-0 z-[255] bg-black/90 flex flex-col items-center justify-center p-4">
          <div className={`tg-circle-frame relative w-64 h-64 md:w-72 md:h-72 bg-black ring-4 ring-white/15 shadow-2xl overflow-hidden ${circlePhase === "recording" ? "recording ring-red-500/70" : ""}`}>
            <video
              ref={circleVideoRef}
              muted
              autoPlay
              playsInline
              className={`tg-circle w-full h-full object-cover ${circlePhase === "uploading" ? "opacity-60" : ""}`}
              style={circleFacing === "user" ? { transform: "scaleX(-1)" } : undefined}
            />
            {(circlePhase === "starting" || circlePhase === "uploading") && (
              <div className="absolute inset-0 flex items-center justify-center text-white/80">
                <Loader2 className="animate-spin" size={28} />
              </div>
            )}
            {circlePhase === "recording" && (
              <div className="absolute top-4 left-1/2 -translate-x-1/2 flex items-center gap-1.5 bg-black/60 text-white text-xs px-2.5 py-1 rounded-full">
                <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
                {formatDuration(circleSeconds)} / 1:00
              </div>
            )}
            {circlePhase === "error" && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center bg-black/70 text-white">
                <Video size={30} className="opacity-60" />
                <div className="text-xs leading-relaxed">{circleError || "Не удалось включить камеру"}</div>
              </div>
            )}
          </div>

          <p className="text-center text-sm text-white/80 mt-4 max-w-xs">
            {circlePhase === "starting"
              ? "Включаем камеру…"
              : circlePhase === "ready"
                ? "Нажмите, чтобы записать кружок"
                : circlePhase === "recording"
                  ? "Нажмите ещё раз — кружок сразу отправится"
                  : circlePhase === "uploading"
                    ? "Отправляем кружок…"
                    : "Можно выбрать готовое видео из галереи"}
          </p>

          {circleError && circlePhase !== "error" && (
            <div className="mt-2 max-w-xs rounded-xl bg-amber-500/15 border border-amber-400/30 px-3 py-2 text-center text-xs text-amber-100">
              {circleError}
            </div>
          )}

          {circlePhase === "error" ? (
            <div className="flex flex-col items-center gap-3 mt-4 w-full max-w-xs">
              <button
                type="button"
                onClick={() => circleGalleryInputRef.current?.click()}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-white text-gray-900 text-sm font-semibold"
              >
                <Upload size={17} /> Выбрать видео из галереи
              </button>
              <div className="flex items-center gap-3 w-full">
                <button
                  type="button"
                  onClick={() => void startCircleCamera(circleFacing)}
                  className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white/15 text-white text-sm font-medium"
                >
                  <RefreshCw size={15} /> Повторить
                </button>
                <button
                  type="button"
                  onClick={closeCircle}
                  className="flex-1 px-4 py-2.5 rounded-xl bg-white/15 text-white text-sm font-medium"
                >
                  Закрыть
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-center gap-7 mt-3">
              <button
                onClick={closeCircle}
                disabled={circlePhase === "uploading"}
                className="w-12 h-12 rounded-full bg-white/15 text-white flex items-center justify-center disabled:opacity-30"
                title="Закрыть"
              >
                <X size={22} />
              </button>

              <div className="relative w-20 h-20 flex items-center justify-center">
                <svg className="absolute inset-0 -rotate-90 pointer-events-none" viewBox="0 0 80 80">
                  <circle cx="40" cy="40" r="37" fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="3" />
                  <circle
                    cx="40"
                    cy="40"
                    r="37"
                    fill="none"
                    stroke="#ef4444"
                    strokeWidth="3"
                    strokeLinecap="round"
                    strokeDasharray={2 * Math.PI * 37}
                    strokeDashoffset={2 * Math.PI * 37 * (1 - (circlePhase === "recording" ? Math.min(1, circleSeconds / 60) : 0))}
                    className="transition-all duration-300"
                  />
                </svg>
                {circlePhase === "uploading" ? (
                  <div className="w-16 h-16 rounded-full bg-white/15 text-white flex items-center justify-center">
                    <Loader2 className="animate-spin" size={26} />
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={circlePhase === "recording" ? finishCircleRecording : startCircleRecording}
                    disabled={circlePhase !== "ready" && circlePhase !== "recording"}
                    className="tg-press relative z-10 w-16 h-16 rounded-full bg-white text-gray-900 flex items-center justify-center shadow-lg disabled:opacity-40"
                    title={circlePhase === "recording" ? "Остановить и отправить" : "Начать запись"}
                  >
                    {circlePhase === "recording"
                      ? <Square size={24} fill="#ef4444" className="text-red-500" />
                      : <span className="w-7 h-7 rounded-full bg-red-500" />}
                  </button>
                )}
              </div>

              <button
                onClick={flipCircleCamera}
                disabled={circlePhase !== "ready"}
                className="w-12 h-12 rounded-full bg-white/15 text-white flex items-center justify-center disabled:opacity-30"
                title="Сменить камеру"
              >
                <SwitchCamera size={22} />
              </button>
            </div>
          )}

          {circlePhase !== "error" && (
            <button
              type="button"
              onClick={() => circleGalleryInputRef.current?.click()}
              className="mt-4 text-xs text-white/70 hover:text-white inline-flex items-center gap-1.5"
            >
              <Upload size={13} /> Или выбрать видео из галереи
            </button>
          )}
          <input
            ref={circleGalleryInputRef}
            type="file"
            accept="video/*"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0] || null;
              event.target.value = "";
              if (file) void pickCircleVideo(file);
            }}
          />
        </div>
      )}

      {deleteTarget && (
        <div className="fixed inset-0 z-[270] bg-black/50 flex items-center justify-center p-4" onClick={() => !deletingMessage && setDeleteTarget(null)}>
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <div className="w-11 h-11 rounded-2xl bg-red-50 text-red-500 flex items-center justify-center mb-3"><Trash2 size={20} /></div>
            <h3 className="font-bold text-gray-900 text-lg">Удалить сообщение?</h3>
            <p className="text-sm text-gray-500 mt-1">Оно исчезнет из чата у всех участников. История сохранится только у администрации.</p>
            <div className="flex gap-2 mt-4">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                disabled={deletingMessage}
                className="flex-1 py-2.5 rounded-xl border border-gray-200 text-sm font-medium text-gray-600 hover:bg-gray-50 disabled:opacity-50"
              >
                Отмена
              </button>
              <button
                type="button"
                onClick={deleteMessage}
                disabled={deletingMessage}
                className="flex-1 py-2.5 rounded-xl bg-red-500 text-white text-sm font-semibold hover:bg-red-600 disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
              >
                {deletingMessage ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={15} />}
                Удалить
              </button>
            </div>
          </div>
        </div>
      )}

      {aliasModal && (
        <div className="fixed inset-0 z-[270] bg-black/50 flex items-end sm:items-center justify-center sm:p-4" onClick={() => setAliasModal(null)}>
          <div className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-2xl bg-white p-5 pb-7 sm:pb-5 shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-bold text-gray-900 text-lg">Имя собеседника</h3>
              <button type="button" onClick={() => setAliasModal(null)} className="text-gray-400 hover:text-gray-600"><X size={20} /></button>
            </div>
            <div className="flex items-center gap-2.5 mb-3">
              <Avatar user={aliasModal} size={38} accent={settings.accent} />
              <div className="text-xs text-gray-500">Сейчас: <span className="font-medium text-gray-700">{displayName(aliasModal)}</span></div>
            </div>
            <input
              value={aliasInput}
              onChange={(event) => setAliasInput(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void saveAlias(); } }}
              placeholder="Как называть этого человека?"
              maxLength={64}
              className="w-full rounded-xl px-3 py-2.5 text-sm bg-gray-50 border outline-none focus:ring-2 focus:ring-blue-500/30"
              autoFocus
            />
            <p className="text-[11px] text-gray-400 mt-1.5">Это имя видите только вы — собеседник его не увидит.</p>
            <div className="flex gap-2 mt-4">
              <button type="button" onClick={() => void resetAlias()} className="px-3 py-2.5 rounded-xl border border-gray-200 text-sm text-gray-600 hover:bg-gray-50">
                Сбросить
              </button>
              <button type="button" onClick={() => void saveAlias()} className="flex-1 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700">
                Сохранить
              </button>
            </div>
          </div>
        </div>
      )}

      {groupEditOpen && activeConversation && (
        <div className="fixed inset-0 z-[270] bg-black/50 flex items-end sm:items-center justify-center sm:p-4" onClick={() => setGroupEditOpen(false)}>
          <div className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-2xl bg-white p-5 pb-7 sm:pb-5 shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-bold text-gray-900 text-lg">Настройки группы</h3>
              <button type="button" onClick={() => setGroupEditOpen(false)} className="text-gray-400 hover:text-gray-600"><X size={20} /></button>
            </div>
            <div className="flex items-center gap-3 mb-4">
              <div className="relative">
                <ConversationAvatar conversation={activeConversation} currentUserId={user?.id} accent={settings.accent} size={64} label={titleFor(activeConversation)} />
                <button
                  type="button"
                  onClick={() => groupAvatarInputRef.current?.click()}
                  disabled={groupAvatarUploading}
                  className="absolute -bottom-1 -right-1 w-7 h-7 rounded-full bg-blue-600 text-white flex items-center justify-center shadow-md disabled:opacity-50"
                  title="Сменить аватарку группы"
                >
                  {groupAvatarUploading ? <Loader2 size={14} className="animate-spin" /> : <Camera size={14} />}
                </button>
              </div>
              <div className="min-w-0">
                <div className="font-semibold text-gray-900 truncate">{activeConversation.title}</div>
                <button
                  type="button"
                  onClick={() => groupAvatarInputRef.current?.click()}
                  disabled={groupAvatarUploading}
                  className="text-xs text-blue-600 font-medium mt-0.5 disabled:opacity-50"
                >
                  {groupAvatarUploading ? "Загружаем…" : "Сменить аватарку"}
                </button>
              </div>
            </div>
            <label className="text-xs font-semibold text-gray-600">Название группы</label>
            <input
              value={groupTitleEdit}
              onChange={(event) => setGroupTitleEdit(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void saveGroupTitle(); } }}
              maxLength={100}
              placeholder="Название группы"
              className="w-full rounded-xl px-3 py-2.5 text-sm bg-gray-50 border outline-none focus:ring-2 focus:ring-blue-500/30 mt-1"
              autoFocus
            />
            <div className="flex gap-2 mt-4">
              <button type="button" onClick={() => setGroupEditOpen(false)} className="flex-1 py-2.5 rounded-xl border border-gray-200 text-sm font-medium text-gray-600 hover:bg-gray-50">
                Отмена
              </button>
              <button type="button" onClick={() => void saveGroupTitle()} className="flex-1 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700">
                Сохранить
              </button>
            </div>
          </div>
        </div>
      )}

      {viewer && (
        <div className="fixed inset-0 z-[260] bg-black/80 flex items-center justify-center p-4" onClick={() => setViewer(null)}>
          <div className="w-full max-w-4xl max-h-[90vh] flex flex-col" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-center justify-between text-white mb-2 gap-3">
              <div className="font-medium truncate">{viewer.name}</div>
              <div className="flex items-center gap-3">
                <a href={fileUrl(viewer.url)} download={viewer.name} className="flex items-center gap-1 text-sm bg-white/15 px-3 py-1.5 rounded-lg">
                  <Download size={15} /> Скачать
                </a>
                <button onClick={() => setViewer(null)}><X size={22} /></button>
              </div>
            </div>
            {viewer.kind === "image" ? (
              <img src={fileUrl(viewer.url)} alt={viewer.name} className="max-h-[80vh] object-contain rounded-xl" />
            ) : viewer.kind === "video" || viewer.kind === "video_note" ? (
              <video
                key={viewer.id}
                src={fileUrl(viewer.url)}
                controls
                autoPlay
                loop
                playsInline
                className={`mx-auto bg-black ${viewer.kind === "video_note" ? "aspect-square tg-circle object-cover" : "max-h-[80vh] w-full rounded-xl"}`}
                style={viewer.kind === "video_note" ? { width: "min(80vw, 62vh, 520px)" } : undefined}
              />
            ) : viewer.kind === "pdf" ? (
              <iframe src={fileUrl(viewer.url)} title={viewer.name} className="w-full h-[80vh] rounded-xl bg-white" />
            ) : (
              <div className="bg-white rounded-xl p-6 text-center text-gray-700">
                <FileText className="mx-auto mb-3" size={40} />
                <div className="font-medium mb-1">{viewer.name}</div>
                <div className="text-sm text-gray-500 mb-4">{formatSize(viewer.size)}</div>
                <a href={fileUrl(viewer.url)} download={viewer.name} className="inline-flex items-center gap-2 bg-blue-600 text-white px-4 py-2 rounded-xl">
                  <Download size={16} /> Скачать файл
                </a>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
