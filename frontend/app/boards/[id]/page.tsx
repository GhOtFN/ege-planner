"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Check, Copy, Eraser, Hand, Loader2, Pencil, Save, Trash2, Undo2, Users, ZoomIn, ZoomOut } from "lucide-react";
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
const MIN_ZOOM = 0.35;
const MAX_ZOOM = 5;

function clampZoom(value: number) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
}

function clampPoint(point: Point, canvas: HTMLCanvasElement): Point {
  return {
    x: Math.min(canvas.width, Math.max(0, point.x)),
    y: Math.min(canvas.height, Math.max(0, point.y)),
  };
}

function applyStrokeStyle(ctx: CanvasRenderingContext2D, stroke: Stroke) {
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.lineWidth = stroke.size;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
}

function drawDot(ctx: CanvasRenderingContext2D, stroke: Stroke, point: Point) {
  applyStrokeStyle(ctx, stroke);
  ctx.beginPath();
  ctx.arc(point.x, point.y, Math.max(1, stroke.size / 2), 0, Math.PI * 2);
  ctx.fill();
}

function drawSegment(ctx: CanvasRenderingContext2D, stroke: Stroke, from: Point, to: Point) {
  if (from.x === to.x && from.y === to.y) return;
  applyStrokeStyle(ctx, stroke);
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.stroke();
}

function drawStroke(ctx: CanvasRenderingContext2D, stroke: Stroke) {
  if (!stroke.points.length) return;
  if (stroke.points.length === 1) {
    drawDot(ctx, stroke, stroke.points[0]);
    return;
  }
  applyStrokeStyle(ctx, stroke);
  ctx.beginPath();
  ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
  for (let i = 1; i < stroke.points.length; i += 1) {
    ctx.lineTo(stroke.points[i].x, stroke.points[i].y);
  }
  ctx.stroke();
}

export default function BoardPage() {
  const params = useParams<{ id: string }>();
  const boardId = params?.id;
  const [board, setBoard] = useState<Board | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [color, setColor] = useState("#111827");
  const [size, setSize] = useState(4);
  const [eraser, setEraser] = useState(false);
  const [handMode, setHandMode] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [tokenReady, setTokenReady] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [viewSize, setViewSize] = useState({ w: 0, h: 0 });
  const [toast, setToast] = useState("");

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const strokesRef = useRef<Stroke[]>([]);
  const liveStrokesRef = useRef<Map<string, Stroke>>(new Map());
  const currentRef = useRef<Stroke | null>(null);
  const drawingRef = useRef(false);
  const sentCountRef = useRef(0);
  const lastLiveSendRef = useRef(0);
  const unsavedRef = useRef<Set<string>>(new Set());
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const disposedRef = useRef(false);
  const handlerRef = useRef<(event: MessageEvent) => void>(() => {});
  const lastPongRef = useRef(0);
  const colorRef = useRef(color);
  const sizeRef = useRef(size);
  const eraserRef = useRef(eraser);
  const zoomRef = useRef(1);
  const panRef = useRef<Point>({ x: 0, y: 0 });
  const spaceRef = useRef(false);
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{
    startDist: number;
    startZoom: number;
    startPan: Point;
    startMid: Point;
  } | null>(null);
  const multiTouchRef = useRef(false);
  const panDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startPan: Point;
  } | null>(null);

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

  const applyView = useCallback((nextZoom: number, nextPan: Point) => {
    const clamped = clampZoom(nextZoom);
    zoomRef.current = clamped;
    panRef.current = nextPan;
    setZoom(clamped);
    setPan(nextPan);
  }, []);

  const resetView = useCallback(() => {
    applyView(1, { x: 0, y: 0 });
  }, [applyView]);

  const zoomBy = useCallback((delta: number) => {
    const old = zoomRef.current;
    const next = clampZoom(Math.round((old + delta) * 100) / 100);
    if (next === old) return;
    const ratio = next / old;
    applyView(next, {
      x: panRef.current.x * ratio,
      y: panRef.current.y * ratio,
    });
  }, [applyView]);

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (const stroke of strokesRef.current) drawStroke(ctx, stroke);
    for (const stroke of liveStrokesRef.current.values()) drawStroke(ctx, stroke);
    if (currentRef.current) drawStroke(ctx, currentRef.current);
  }, []);

  const saveBoard = useCallback(async () => {
    if (!boardId) return;
    setSaving(true);
    const idsToSave = strokesRef.current
      .map((stroke) => stroke.id)
      .filter((id): id is string => Boolean(id));
    const res = await apiFetch(`/boards/${boardId}/data`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: { strokes: strokesRef.current } }),
    });
    setSaving(false);
    if (res.ok) {
      for (const id of idsToSave) unsavedRef.current.delete(id);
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
      // Снимок с сервера — источник истины. Локальные штрихи, ещё не
      // сохранённые на сервере (например, нарисованные без связи), сохраняем.
      if (drawingRef.current) return;
      const remote = payload.strokes as Stroke[];
      const remoteIds = new Set(remote.map((stroke) => stroke.id).filter(Boolean));
      const localOnly = strokesRef.current.filter(
        (stroke) => stroke.id && unsavedRef.current.has(stroke.id) && !remoteIds.has(stroke.id),
      );
      strokesRef.current = [...remote, ...localOnly];
      liveStrokesRef.current.clear();
      setCanUndo(strokesRef.current.length > 0);
      redraw();
      return;
    }

    if (payload.type === "stroke_live" && payload.stroke) {
      // Инкрементальный пакет: рисуем только новые точки, без полной перерисовки.
      const incoming = payload.stroke as Stroke;
      const id = incoming.id;
      if (!id || !Array.isArray(incoming.points) || incoming.points.length === 0) return;
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) return;
      let live = liveStrokesRef.current.get(id);
      if (!live) {
        live = { id, color: incoming.color || "#111827", size: incoming.size || 4, points: [] };
        liveStrokesRef.current.set(id, live);
      }
      for (const point of incoming.points) {
        const previous = live.points[live.points.length - 1];
        live.points.push(point);
        if (previous) drawSegment(ctx, live, previous, point);
        else drawDot(ctx, live, point);
      }
      return;
    }

    if (payload.type === "stroke_cancel" && payload.id) {
      if (liveStrokesRef.current.delete(payload.id)) redraw();
      return;
    }

    if (payload.type === "stroke" && payload.stroke) {
      const stroke = payload.stroke as Stroke;
      const id = stroke.id;
      const points = Array.isArray(stroke.points) ? stroke.points : [];
      if (id && strokesRef.current.some((item) => item.id === id)) {
        liveStrokesRef.current.delete(id);
        return;
      }
      const ctx = canvasRef.current?.getContext("2d");
      const live = id ? liveStrokesRef.current.get(id) : undefined;
      if (id) liveStrokesRef.current.delete(id);
      if (ctx) {
        if (live) {
          // Дорисовываем только хвост, не попавший в live-пакеты.
          for (let i = live.points.length; i < points.length; i += 1) {
            if (i > 0) drawSegment(ctx, stroke, points[i - 1], points[i]);
            else drawDot(ctx, stroke, points[0]);
          }
        } else {
          drawStroke(ctx, { ...stroke, points });
        }
      }
      strokesRef.current.push({ ...stroke, points });
      setCanUndo(true);
      return;
    }

    if (payload.type === "undo") {
      const removed = strokesRef.current.pop();
      if (removed?.id) unsavedRef.current.delete(removed.id);
      setCanUndo(strokesRef.current.length > 0);
      redraw();
      return;
    }

    if (payload.type === "clear") {
      strokesRef.current = [];
      liveStrokesRef.current.clear();
      unsavedRef.current.clear();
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
      const localOnly = strokesRef.current.filter(
        (stroke) => stroke.id && unsavedRef.current.has(stroke.id) && !remoteIds.has(stroke.id),
      );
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
      unsavedRef.current.clear();
      setCanUndo(strokesRef.current.length > 0);
      applyView(1, { x: 0, y: 0 });
      setTimeout(redraw, 50);
    } else {
      const payload = await res.json().catch(() => ({}));
      setError(payload.detail || "Нет доступа к доске");
    }
    setLoading(false);
  }, [boardId, token, tokenReady, redraw, applyView]);

  useEffect(() => { loadBoard(); }, [loadBoard]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, []);

  const isReady = Boolean(board) && !loading && !error;

  // Размер области просмотра: холст 1600×900 вписывается в неё и масштабируется.
  useEffect(() => {
    if (!isReady) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    const update = () => {
      setViewSize((prev) => (
        prev.w === viewport.clientWidth && prev.h === viewport.clientHeight
          ? prev
          : { w: viewport.clientWidth, h: viewport.clientHeight }
      ));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [isReady]);

  // Колесо мыши и пинч на трекпаде (wheel с ctrlKey) — масштаб вокруг курсора.
  useEffect(() => {
    if (!isReady) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = viewport.getBoundingClientRect();
      const cursorX = event.clientX - rect.left - rect.width / 2;
      const cursorY = event.clientY - rect.top - rect.height / 2;
      const unit = event.deltaMode === 1 ? 24 : event.deltaMode === 2 ? rect.height : 1;
      const delta = event.deltaY * unit;
      if (!delta) return;
      const sensitivity = event.ctrlKey ? 0.01 : 0.0018;
      const factor = Math.min(2, Math.max(0.5, Math.exp(-delta * sensitivity)));
      const oldZoom = zoomRef.current;
      const nextZoom = clampZoom(oldZoom * factor);
      if (nextZoom === oldZoom) return;
      const ratio = nextZoom / oldZoom;
      const currentPan = panRef.current;
      applyView(nextZoom, {
        x: cursorX - (cursorX - currentPan.x) * ratio,
        y: cursorY - (cursorY - currentPan.y) * ratio,
      });
    };
    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", onWheel);
  }, [isReady, applyView]);

  // Пробел + перетаскивание — перемещение доски без рисования.
  useEffect(() => {
    if (!isReady) return;
    const isTyping = (target: EventTarget | null) => {
      const element = target as HTMLElement | null;
      if (!element) return false;
      return element.tagName === "INPUT"
        || element.tagName === "TEXTAREA"
        || element.tagName === "SELECT"
        || element.isContentEditable;
    };
    const down = (event: KeyboardEvent) => {
      if (event.code !== "Space" || isTyping(event.target)) return;
      event.preventDefault();
      if (!spaceRef.current) {
        spaceRef.current = true;
        setSpaceHeld(true);
      }
    };
    const up = (event: KeyboardEvent) => {
      if (event.code !== "Space") return;
      if (spaceRef.current) {
        spaceRef.current = false;
        setSpaceHeld(false);
      }
    };
    const blur = () => {
      spaceRef.current = false;
      setSpaceHeld(false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, [isReady]);

  const pointFromClient = (clientX: number, clientY: number): Point | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return {
      x: ((clientX - rect.left) / rect.width) * canvas.width,
      y: ((clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const viewportCenterPoint = (clientX: number, clientY: number): Point => {
    const viewport = viewportRef.current;
    if (!viewport) return { x: 0, y: 0 };
    const rect = viewport.getBoundingClientRect();
    return {
      x: clientX - rect.left - rect.width / 2,
      y: clientY - rect.top - rect.height / 2,
    };
  };

  const cancelCurrentStroke = () => {
    const stroke = currentRef.current;
    drawingRef.current = false;
    currentRef.current = null;
    sentCountRef.current = 0;
    if (stroke?.id) sendSocket({ type: "stroke_cancel", id: stroke.id });
    redraw();
  };

  const finishStroke = () => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    const stroke = currentRef.current;
    currentRef.current = null;
    sentCountRef.current = 0;
    if (!stroke) return;
    strokesRef.current.push(stroke);
    if (stroke.id) unsavedRef.current.add(stroke.id);
    setCanUndo(true);
    sendSocket({ type: "stroke", stroke });
    scheduleSave();
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!board) return;
    const viewport = viewportRef.current;
    if (!viewport) return;

    if (event.pointerType === "touch") {
      pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointersRef.current.size >= 2) {
        event.preventDefault();
        try { viewport.setPointerCapture(event.pointerId); } catch {}
        if (!pinchRef.current) {
          if (drawingRef.current) cancelCurrentStroke();
          if (panDragRef.current) {
            panDragRef.current = null;
            setIsPanning(false);
          }
          const pts = Array.from(pointersRef.current.values()).slice(0, 2);
          const mid = viewportCenterPoint((pts[0].x + pts[1].x) / 2, (pts[0].y + pts[1].y) / 2);
          pinchRef.current = {
            startDist: Math.max(1, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)),
            startZoom: zoomRef.current,
            startPan: { ...panRef.current },
            startMid: mid,
          };
          multiTouchRef.current = true;
        }
        return;
      }
      if (multiTouchRef.current) return;
    } else if (event.button === 2) {
      return;
    }

    const wantsPan = handMode || spaceRef.current || event.button === 1;
    if (wantsPan) {
      event.preventDefault();
      try { viewport.setPointerCapture(event.pointerId); } catch {}
      panDragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startPan: { ...panRef.current },
      };
      setIsPanning(true);
      return;
    }

    if (event.button !== 0) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const raw = pointFromClient(event.clientX, event.clientY);
    if (!raw) return;
    if (raw.x < 0 || raw.y < 0 || raw.x > canvas.width || raw.y > canvas.height) return;
    event.preventDefault();
    try { viewport.setPointerCapture(event.pointerId); } catch {}

    drawingRef.current = true;
    const point = clampPoint(raw, canvas);
    const id = typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const stroke: Stroke = {
      id,
      color: eraserRef.current ? "#ffffff" : colorRef.current,
      size: eraserRef.current ? Math.max(10, sizeRef.current * 4) : sizeRef.current,
      points: [point],
    };
    currentRef.current = stroke;
    sentCountRef.current = 1;
    const ctx = canvas.getContext("2d");
    if (ctx) drawDot(ctx, stroke, point);
    sendSocket({
      type: "stroke_live",
      stroke: { id, color: stroke.color, size: stroke.size, points: [point] },
    });
    lastLiveSendRef.current = performance.now();
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") {
      const tracked = pointersRef.current.get(event.pointerId);
      if (tracked) {
        tracked.x = event.clientX;
        tracked.y = event.clientY;
      }
      const pinch = pinchRef.current;
      if (pinch && pointersRef.current.size >= 2) {
        event.preventDefault();
        const pts = Array.from(pointersRef.current.values()).slice(0, 2);
        const dist = Math.max(1, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y));
        const mid = viewportCenterPoint((pts[0].x + pts[1].x) / 2, (pts[0].y + pts[1].y) / 2);
        const nextZoom = clampZoom(pinch.startZoom * (dist / pinch.startDist));
        const worldX = (pinch.startMid.x - pinch.startPan.x) / pinch.startZoom;
        const worldY = (pinch.startMid.y - pinch.startPan.y) / pinch.startZoom;
        applyView(nextZoom, {
          x: mid.x - worldX * nextZoom,
          y: mid.y - worldY * nextZoom,
        });
        return;
      }
      if (multiTouchRef.current) return;
    }

    const panDrag = panDragRef.current;
    if (panDrag && panDrag.pointerId === event.pointerId) {
      event.preventDefault();
      const nextPan = {
        x: panDrag.startPan.x + (event.clientX - panDrag.startX),
        y: panDrag.startPan.y + (event.clientY - panDrag.startY),
      };
      panRef.current = nextPan;
      setPan(nextPan);
      return;
    }

    if (!drawingRef.current || !currentRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    event.preventDefault();

    const native = event.nativeEvent as PointerEvent & { getCoalescedEvents?: () => PointerEvent[] };
    let sampleEvents: Array<{ clientX: number; clientY: number }> = [event];
    if (typeof native.getCoalescedEvents === "function") {
      const coalesced = native.getCoalescedEvents();
      if (coalesced && coalesced.length) sampleEvents = coalesced;
    }

    const stroke = currentRef.current;
    for (const sample of sampleEvents) {
      const raw = pointFromClient(sample.clientX, sample.clientY);
      if (!raw) continue;
      const point = clampPoint(raw, canvas);
      const previous = stroke.points[stroke.points.length - 1];
      if (previous && Math.abs(previous.x - point.x) < 0.01 && Math.abs(previous.y - point.y) < 0.01) continue;
      stroke.points.push(point);
      if (previous) drawSegment(ctx, stroke, previous, point);
      else drawDot(ctx, stroke, point);
    }

    const now = performance.now();
    if (now - lastLiveSendRef.current >= 20) {
      const start = sentCountRef.current;
      if (stroke.points.length > start) {
        sendSocket({
          type: "stroke_live",
          stroke: {
            id: stroke.id,
            color: stroke.color,
            size: stroke.size,
            points: stroke.points.slice(start),
          },
        });
        sentCountRef.current = stroke.points.length;
        lastLiveSendRef.current = now;
      }
    }
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") {
      pointersRef.current.delete(event.pointerId);
      if (pinchRef.current) {
        if (pointersRef.current.size < 2) pinchRef.current = null;
        if (pointersRef.current.size === 0) multiTouchRef.current = false;
        return;
      }
      if (multiTouchRef.current) {
        if (pointersRef.current.size === 0) multiTouchRef.current = false;
        return;
      }
    }

    const panDrag = panDragRef.current;
    if (panDrag && panDrag.pointerId === event.pointerId) {
      panDragRef.current = null;
      setIsPanning(false);
      try { viewportRef.current?.releasePointerCapture(event.pointerId); } catch {}
      return;
    }

    if (drawingRef.current) {
      if (event.type === "pointercancel") cancelCurrentStroke();
      else finishStroke();
    }
    try { viewportRef.current?.releasePointerCapture(event.pointerId); } catch {}
  };

  const undo = () => {
    if (!strokesRef.current.length) return;
    const removed = strokesRef.current.pop();
    if (removed?.id) unsavedRef.current.delete(removed.id);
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
    unsavedRef.current.clear();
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

  const baseW = viewSize.w > 0 && viewSize.h > 0
    ? Math.min(viewSize.w, (viewSize.h * 16) / 9)
    : 0;
  const baseH = (baseW * 9) / 16;
  const panMode = handMode || spaceHeld;
  const cursorClass = isPanning ? "cursor-grabbing" : panMode ? "cursor-grab" : eraser ? "cursor-cell" : "cursor-crosshair";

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
            <div className="flex items-center gap-1 bg-white border rounded-xl px-1 py-1" title="Масштаб доски: колесо мыши, пинч на трекпаде или два пальца на телефоне">
              <button
                onClick={() => zoomBy(-0.25)}
                disabled={zoom <= MIN_ZOOM + 0.001}
                className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-600 disabled:opacity-30"
                title="Уменьшить"
              >
                <ZoomOut size={16} />
              </button>
              <button
                onClick={resetView}
                className="px-1 text-xs font-medium text-gray-700 min-w-[44px]"
                title="Сбросить масштаб и положение"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                onClick={() => zoomBy(0.25)}
                disabled={zoom >= MAX_ZOOM - 0.001}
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
              onClick={() => { setEraser(false); setHandMode(false); }}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm border ${!eraser && !handMode ? "bg-blue-600 text-white border-blue-600" : "bg-white text-gray-600"}`}
            >
              <Pencil size={15} /> Кисть
            </button>
            <button
              onClick={() => { setEraser(true); setHandMode(false); }}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm border ${eraser && !handMode ? "bg-blue-600 text-white border-blue-600" : "bg-white text-gray-600"}`}
            >
              <Eraser size={15} /> Ластик
            </button>
            <button
              onClick={() => { setHandMode((value) => !value); setEraser(false); }}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm border ${handMode ? "bg-blue-600 text-white border-blue-600" : "bg-white text-gray-600"}`}
              title="Двигать доску: также пробел + перетаскивание или средняя кнопка мыши"
            >
              <Hand size={15} /> Рука
            </button>

            <div className="w-px h-7 bg-gray-200 mx-1" />

            <div className="flex items-center gap-1.5">
              {COLORS.map((value) => (
                <button
                  key={value}
                  onClick={() => { setColor(value); setEraser(false); setHandMode(false); }}
                  className={`w-7 h-7 rounded-full border-2 ${color === value && !eraser && !handMode ? "ring-2 ring-blue-400 ring-offset-1" : ""}`}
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

          <div
            ref={viewportRef}
            className={`relative w-full h-[62vh] md:h-[70vh] min-h-[340px] overflow-hidden rounded-xl border bg-gray-50 touch-none select-none ${cursorClass}`}
            style={{ touchAction: "none" }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onContextMenu={(event) => event.preventDefault()}
          >
            <div
              className="absolute left-1/2 top-1/2 will-change-transform"
              style={{
                width: baseW || 1600,
                height: baseH || 900,
                transform: `translate(-50%, -50%) translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                opacity: baseW ? 1 : 0,
                touchAction: "none",
              }}
            >
              <canvas
                ref={canvasRef}
                width={1600}
                height={900}
                className="block w-full h-full pointer-events-none rounded-lg shadow-sm bg-white"
              />
            </div>
            <div className="absolute bottom-2 left-2 right-2 pointer-events-none flex justify-center">
              <span className="hidden sm:inline text-[11px] text-gray-500 bg-white/80 backdrop-blur px-2.5 py-1 rounded-full">
                Колесо / пинч — масштаб · Пробел + перетаскивание, «Рука» или средняя кнопка — двигать доску
              </span>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
