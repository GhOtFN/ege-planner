"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft, Check, Copy, Eraser, Loader2, Pencil, Save, Trash2, Undo2, Users, ZoomIn, ZoomOut } from "lucide-react";
import { API_URL, apiFetch, getAccessToken } from "../../lib/api";

type Point = { x: number; y: number };
type Stroke = { id?: string; color: string; size: number; points: Point[] };
type Board = {
  id: string;
  title: string;
  code: string;
  share_token: string;
  owner_id: string;
  role: string;
  is_owner: boolean;
  data: { strokes?: Stroke[]; background?: string };
};

const COLORS = ["#111827", "#ef4444", "#f59e0b", "#10b981", "#3b82f6", "#8b5cf6", "#ec4899", "#ffffff"];
const SIZES = [2, 4, 8, 14, 22];

export default function BoardPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const boardId = params?.id;
  const [board, setBoard] = useState<Board | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [color, setColor] = useState("#111827");
  const [size, setSize] = useState(4);
  const [eraser, setEraser] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [tokenReady, setTokenReady] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [toast, setToast] = useState("");

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const strokesRef = useRef<Stroke[]>([]);
  const liveStrokesRef = useRef<Map<string, Stroke>>(new Map());
  const currentRef = useRef<Stroke | null>(null);
  const drawingRef = useRef(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const disposedRef = useRef(false);
  const lastLiveSendRef = useRef(0);
  const handlerRef = useRef<(event: MessageEvent) => void>(() => {});
  const lastPongRef = useRef(0);
  const colorRef = useRef(color);
  const sizeRef = useRef(size);
  const eraserRef = useRef(eraser);

  useEffect(() => { colorRef.current = color; }, [color]);
  useEffect(() => { sizeRef.current = size; }, [size]);
  useEffect(() => { eraserRef.current = eraser; }, [eraser]);

  useEffect(() => {
    setToken(new URLSearchParams(window.location.search).get("token"));
    setTokenReady(true);
  }, []);

  const showToast = (text: string) => {
    setToast(text);
    setTimeout(() => setToast(""), 2500);
  };

  const drawStroke = useCallback((ctx: CanvasRenderingContext2D, stroke: Stroke) => {
    if (!stroke.points.length) return;
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    ctx.lineWidth = stroke.size;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (stroke.points.length === 1) {
      const point = stroke.points[0];
      ctx.beginPath();
      ctx.arc(point.x, point.y, Math.max(1, stroke.size / 2), 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    ctx.beginPath();
    ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
    for (let i = 1; i < stroke.points.length; i += 1) {
      ctx.lineTo(stroke.points[i].x, stroke.points[i].y);
    }
    ctx.stroke();
  }, []);

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (const stroke of strokesRef.current) drawStroke(ctx, stroke);
    for (const stroke of liveStrokesRef.current.values()) drawStroke(ctx, stroke);
  }, [drawStroke]);

  const saveBoard = useCallback(async () => {
    if (!boardId) return;
    setSaving(true);
    const res = await apiFetch(`/boards/${boardId}/data`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: { strokes: strokesRef.current } }),
    });
    setSaving(false);
    if (res.ok) {
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } else {
      showToast("Не удалось сохранить доску");
    }
  }, [boardId]);

  const scheduleSave = useCallback(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => saveBoard(), 700);
  }, [saveBoard]);

  const sendSocket = useCallback((payload: Record<string, unknown>) => {
    const socket = wsRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(payload));
    }
  }, []);

  const handleSocketMessage = useCallback((event: MessageEvent) => {
    let payload: any;
    try {
      payload = JSON.parse(event.data);
    } catch {
      return;
    }

    lastPongRef.current = Date.now();

    if (payload.type === "snapshot" && Array.isArray(payload.strokes)) {
      // Снимок с сервера — источник истины. Локальные штрихи, которых ещё нет
      // в снимке (например, нарисованные без связи), сохраняем.
      if (drawingRef.current) return;
      const remote = payload.strokes as Stroke[];
      const remoteIds = new Set(remote.map((stroke) => stroke.id).filter(Boolean));
      const localOnly = strokesRef.current.filter((stroke) => !stroke.id || !remoteIds.has(stroke.id));
      strokesRef.current = [...remote, ...localOnly];
      setCanUndo(strokesRef.current.length > 0);
      redraw();
      return;
    }

    if (payload.type === "stroke_live" && payload.stroke) {
      const stroke = payload.stroke as Stroke;
      const key = stroke.id || `${payload.sender || "remote"}:${stroke.points?.[0]?.x ?? 0}:${stroke.points?.[0]?.y ?? 0}`;
      liveStrokesRef.current.set(key, { ...stroke, id: key });
      redraw();
      return;
    }

    if (payload.type === "stroke" && payload.stroke) {
      const stroke = payload.stroke as Stroke;
      if (stroke.id) liveStrokesRef.current.delete(stroke.id);
      if (!stroke.id || !strokesRef.current.some((item) => item.id === stroke.id)) {
        strokesRef.current.push(stroke);
      }
      setCanUndo(true);
      redraw();
      return;
    }

    if (payload.type === "undo") {
      strokesRef.current.pop();
      setCanUndo(strokesRef.current.length > 0);
      redraw();
      return;
    }

    if (payload.type === "clear") {
      strokesRef.current = [];
      liveStrokesRef.current.clear();
      setCanUndo(false);
      redraw();
    }
  }, [redraw]);

  useEffect(() => {
    handlerRef.current = handleSocketMessage;
  }, [handleSocketMessage]);

  const connectSocket = useCallback(() => {
    if (!boardId || disposedRef.current) return;
    const accessToken = getAccessToken();
    if (!accessToken) return;
    const current = wsRef.current;
    if (current && current.readyState <= WebSocket.OPEN) return;

    const share = board?.share_token ? `&share=${encodeURIComponent(board.share_token)}` : "";
    let socket: WebSocket;
    try {
      const target = new URL(
        `${(API_URL || window.location.origin).replace(/\/$/, "")}/boards/ws/${boardId}?token=${encodeURIComponent(accessToken)}${share}`,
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
      lastPongRef.current = Date.now();
    };
    socket.onmessage = (event) => handlerRef.current(event);
    socket.onclose = (event) => {
      if (wsRef.current === socket) wsRef.current = null;
      if (disposedRef.current || wsRef.current !== null) return;
      const delay = event.code === 1008 ? 1500 : 2200;
      reconnectRef.current = setTimeout(() => connectSocket(), delay);
    };
    socket.onerror = () => {
      try { socket.close(); } catch {}
    };
  }, [boardId, board?.share_token]);

  useEffect(() => {
    if (!board) return;
    disposedRef.current = false;
    connectSocket();
    const ping = setInterval(() => {
      const socket = wsRef.current;
      if (!socket || socket.readyState !== WebSocket.OPEN) return;
      if (Date.now() - lastPongRef.current > 60000) {
        try { socket.close(); } catch {}
        return;
      }
      socket.send(JSON.stringify({ type: "ping" }));
    }, 20000);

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
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [board?.id, board?.share_token, connectSocket]);

  // Если WebSocket недоступен, доска подтягивает изменения опросом.
  useEffect(() => {
    if (!boardId) return;
    const sync = async () => {
      if (document.visibilityState === "hidden" || drawingRef.current) return;
      if (wsRef.current?.readyState === WebSocket.OPEN) return;
      const res = await apiFetch(`/boards/${boardId}`);
      if (!res.ok) return;
      const data: Board = await res.json();
      const remote = data.data?.strokes || [];
      const remoteIds = new Set(remote.map((stroke) => stroke.id).filter(Boolean));
      const localOnly = strokesRef.current.filter((stroke) => !stroke.id || !remoteIds.has(stroke.id));
      const merged = [...remote, ...localOnly];
      const same = merged.length === strokesRef.current.length
        && merged.every((stroke, index) => stroke.id === strokesRef.current[index]?.id);
      if (!same) {
        strokesRef.current = merged;
        setCanUndo(merged.length > 0);
        redraw();
      }
    };
    const interval = setInterval(sync, 3000);
    return () => clearInterval(interval);
  }, [boardId, redraw]);

  const loadBoard = useCallback(async () => {
    if (!boardId || !tokenReady) return;
    setLoading(true);
    const query = token ? `?token=${encodeURIComponent(token)}` : "";
    const res = await apiFetch(`/boards/${boardId}${query}`);
    if (res.ok) {
      const data: Board = await res.json();
      setError("");
      setBoard(data);
      strokesRef.current = data.data?.strokes || [];
      liveStrokesRef.current.clear();
      setCanUndo(strokesRef.current.length > 0);
      setTimeout(redraw, 50);
    } else {
      const payload = await res.json().catch(() => ({}));
      setError(payload.detail || "Нет доступа к доске");
    }
    setLoading(false);
  }, [boardId, token, tokenReady, redraw]);

  useEffect(() => { loadBoard(); }, [loadBoard]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, []);

  const pointFromEvent = (event: React.PointerEvent<HTMLCanvasElement>): Point => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / rect.width) * canvas.width,
      y: ((event.clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!board) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    drawingRef.current = true;
    const point = pointFromEvent(event);
    const id = typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    currentRef.current = {
      id,
      color: eraserRef.current ? "#ffffff" : colorRef.current,
      size: eraserRef.current ? Math.max(10, sizeRef.current * 4) : sizeRef.current,
      points: [point],
    };
    const ctx = canvas.getContext("2d");
    if (ctx) drawStroke(ctx, currentRef.current);
    sendSocket({ type: "stroke_live", stroke: currentRef.current });
  };

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || !currentRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    event.preventDefault();
    const point = pointFromEvent(event);
    const stroke = currentRef.current;
    const previous = stroke.points[stroke.points.length - 1];
    stroke.points.push(point);
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = stroke.size;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(previous.x, previous.y);
    ctx.lineTo(point.x, point.y);
    ctx.stroke();

    const now = Date.now();
    if (now - lastLiveSendRef.current >= 50) {
      lastLiveSendRef.current = now;
      sendSocket({ type: "stroke_live", stroke });
    }
  };

  const finishStroke = () => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    if (currentRef.current) {
      const stroke = currentRef.current;
      strokesRef.current.push(stroke);
      currentRef.current = null;
      setCanUndo(true);
      sendSocket({ type: "stroke", stroke });
      scheduleSave();
    }
  };

  const undo = () => {
    if (!strokesRef.current.length) return;
    strokesRef.current.pop();
    setCanUndo(strokesRef.current.length > 0);
    redraw();
    sendSocket({ type: "undo" });
    scheduleSave();
  };

  const clearBoard = () => {
    if (!strokesRef.current.length) return;
    if (!confirm("Очистить доску?")) return;
    strokesRef.current = [];
    liveStrokesRef.current.clear();
    setCanUndo(false);
    redraw();
    sendSocket({ type: "clear" });
    scheduleSave();
  };

  const copyShareLink = async () => {
    if (!board) return;
    const link = `${window.location.origin}/boards/${board.id}?token=${board.share_token}`;
    try {
      await navigator.clipboard.writeText(link);
      showToast("Ссылка скопирована");
    } catch {
      showToast(link);
    }
  };

  const copyCode = async () => {
    if (!board) return;
    try {
      await navigator.clipboard.writeText(board.code);
      showToast("Код скопирован");
    } catch {
      showToast(board.code);
    }
  };

  if (loading) {
    return <div className="min-h-screen bg-gray-50 flex items-center justify-center text-gray-500"><Loader2 className="animate-spin" /></div>;
  }

  if (error || !board) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4">
        <div className="bg-white border rounded-2xl p-8 text-center max-w-sm w-full">
          <p className="font-semibold text-gray-800 mb-1">{error || "Доска не найдена"}</p>
          <p className="text-sm text-gray-500 mb-4">Проверьте код или попросите ссылку у владельца доски.</p>
          <Link href="/boards" className="inline-block bg-blue-600 text-white px-4 py-2 rounded-xl text-sm">К доскам</Link>
        </div>
      </div>
    );
  }

  return (
    <main className="min-h-screen bg-gray-100">
      {toast && <div className="fixed top-4 right-4 z-[100] bg-gray-900 text-white px-4 py-2 rounded-xl shadow-lg text-sm max-w-xs truncate">{toast}</div>}

      <div className="max-w-7xl mx-auto p-3 md:p-5">
        <div className="flex flex-wrap items-center gap-3 mb-3">
          <Link href="/boards" className="p-2 bg-white border rounded-xl hover:bg-gray-50"><ArrowLeft size={20} /></Link>
          <div className="min-w-0">
            <h1 className="text-lg md:text-xl font-bold text-gray-800 truncate">{board.title}</h1>
            <div className="text-xs text-gray-500 flex items-center gap-2">
              <button onClick={copyCode} className="font-mono bg-white border px-1.5 py-0.5 rounded hover:bg-gray-50" title="Скопировать код">{board.code}</button>
              <span className="flex items-center gap-1"><Users size={12} /> {board.is_owner ? "ваша доска" : "совместный доступ"}</span>
            </div>
          </div>
          <div className="ml-auto flex items-center gap-2">
            <div className="flex items-center gap-1 bg-white border rounded-xl px-1 py-1" title="Масштаб доски">
              <button
                onClick={() => setZoom((value) => Math.max(0.5, Math.round((value - 0.25) * 100) / 100))}
                disabled={zoom <= 0.5}
                className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-600 disabled:opacity-30"
                title="Уменьшить"
              >
                <ZoomOut size={16} />
              </button>
              <button
                onClick={() => setZoom(1)}
                className="px-1 text-xs font-medium text-gray-700 min-w-[44px]"
                title="Сбросить масштаб"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                onClick={() => setZoom((value) => Math.min(3, Math.round((value + 0.25) * 100) / 100))}
                disabled={zoom >= 3}
                className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-600 disabled:opacity-30"
                title="Увеличить"
              >
                <ZoomIn size={16} />
              </button>
            </div>
            <button onClick={copyShareLink} className="flex items-center gap-1.5 bg-white border px-3 py-2 rounded-xl text-sm text-gray-700 hover:bg-gray-50">
              <Copy size={15} /> Ссылка
            </button>
            <button onClick={saveBoard} disabled={saving} className="flex items-center gap-1.5 bg-blue-600 text-white px-3 py-2 rounded-xl text-sm font-medium disabled:opacity-50">
              {saving ? <Loader2 size={15} className="animate-spin" /> : saved ? <Check size={15} /> : <Save size={15} />}
              {saving ? "Сохраняем" : saved ? "Сохранено" : "Сохранить"}
            </button>
          </div>
        </div>

        <div className="bg-white rounded-2xl border shadow-sm p-2 md:p-3">
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <button
              onClick={() => setEraser(false)}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm border ${!eraser ? "bg-blue-600 text-white border-blue-600" : "bg-white text-gray-600"}`}
            >
              <Pencil size={15} /> Кисть
            </button>
            <button
              onClick={() => setEraser(true)}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm border ${eraser ? "bg-blue-600 text-white border-blue-600" : "bg-white text-gray-600"}`}
            >
              <Eraser size={15} /> Ластик
            </button>

            <div className="w-px h-7 bg-gray-200 mx-1" />

            <div className="flex items-center gap-1.5">
              {COLORS.map((value) => (
                <button
                  key={value}
                  onClick={() => { setColor(value); setEraser(false); }}
                  className={`w-7 h-7 rounded-full border-2 ${color === value && !eraser ? "ring-2 ring-blue-400 ring-offset-1" : ""}`}
                  style={{ background: value, borderColor: value === "#ffffff" ? "#d1d5db" : value }}
                  title={value}
                />
              ))}
            </div>

            <div className="w-px h-7 bg-gray-200 mx-1" />

            <div className="flex items-center gap-1.5">
              {SIZES.map((value) => (
                <button
                  key={value}
                  onClick={() => setSize(value)}
                  className={`w-8 h-8 rounded-lg border flex items-center justify-center ${size === value ? "bg-gray-900 border-gray-900" : "bg-white"}`}
                  title={`Толщина ${value}`}
                >
                  <span className={`rounded-full ${size === value ? "bg-white" : "bg-gray-700"}`} style={{ width: Math.min(value, 14), height: Math.min(value, 14) }} />
                </button>
              ))}
            </div>

            <div className="ml-auto flex items-center gap-2">
              <button onClick={undo} disabled={!canUndo} className="flex items-center gap-1.5 px-3 py-2 rounded-xl border bg-white text-sm text-gray-700 disabled:opacity-40">
                <Undo2 size={15} /> Отменить
              </button>
              <button onClick={clearBoard} disabled={!canUndo} className="flex items-center gap-1.5 px-3 py-2 rounded-xl border bg-white text-sm text-red-600 disabled:opacity-40">
                <Trash2 size={15} /> Очистить
              </button>
            </div>
          </div>

          <div className="w-full overflow-auto rounded-xl border bg-white">
            <div className="mx-auto" style={{ width: `${Math.round(zoom * 100)}%` }}>
              <canvas
                ref={canvasRef}
                width={1600}
                height={900}
                className="w-full h-auto touch-none cursor-crosshair block"
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={finishStroke}
                onPointerCancel={finishStroke}
                onPointerLeave={finishStroke}
              />
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
