"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft, Check, Copy, Eraser, Hand, Highlighter, ImagePlus, Loader2, MousePointer2,
  Pencil, Save, Shapes, Trash2, Type, Undo2, Users, X, Zap, ZoomIn, ZoomOut,
} from "lucide-react";
import { API_URL, apiFetch, getAccessToken } from "../../lib/api";
import { useAuth } from "../../providers/AuthProvider";

// ───────────────────────────── Типы ─────────────────────────────

type Point = { x: number; y: number };
type Bounds = { x: number; y: number; w: number; h: number };

type StrokeObj = {
  id: string;
  type: "stroke" | "highlighter";
  color: string;
  size: number;
  points: Point[];
  owner?: string;
  ownerName?: string;
};

type ShapeKind =
  | "rect" | "roundRect" | "ellipse" | "triangle" | "diamond" | "pentagon" | "hexagon"
  | "star" | "arrowRight" | "arrowLeft" | "line" | "cloud" | "bubble" | "heart"
  | "lightning" | "cylinder" | "note";

type ShapeObj = {
  id: string;
  type: "shape";
  shape: ShapeKind;
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  fill: string;
  strokeWidth: number;
  text?: string;
  owner?: string;
  ownerName?: string;
};

type ImageObj = {
  id: string;
  type: "image";
  x: number;
  y: number;
  w: number;
  h: number;
  src: string;
  name?: string;
  owner?: string;
  ownerName?: string;
};

type TextObj = {
  id: string;
  type: "text";
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  color: string;
  fontSize: number;
  owner?: string;
  ownerName?: string;
};

type BoardObj = StrokeObj | ShapeObj | ImageObj | TextObj;
type BoardData = { objects?: BoardObj[]; strokes?: StrokeObj[]; background?: string };

type Board = {
  id: string;
  title: string;
  code: string;
  share_token: string;
  owner_id: string;
  role: string;
  is_owner: boolean;
  data: BoardData;
};

type Tool = "select" | "pen" | "highlighter" | "shape" | "text" | "image" | "eraser" | "laser" | "hand";
type Handle = "nw" | "ne" | "sw" | "se";

type RemotePresence = {
  user_id: string;
  name: string;
  x: number | null;
  y: number | null;
  tool: string;
  drawing: boolean;
  color?: string;
};

type LaserTrail = { points: Array<Point & { t: number }>; color: string };

type UndoEntry =
  | { kind: "add"; ids: string[] }
  | { kind: "delete"; objects: BoardObj[] }
  | { kind: "update"; before: BoardObj; after: BoardObj }
  | { kind: "clear"; objects: BoardObj[] };

type Interaction =
  | { kind: "stroke"; pointerId: number; stroke: StrokeObj; sentCount: number; lastSent: number }
  | { kind: "shape"; pointerId: number; start: Point; draft: ShapeObj }
  | { kind: "image"; pointerId: number; start: Point; rect: Bounds }
  | { kind: "move"; pointerId: number; id: string; startWorld: Point; original: BoardObj; changed: boolean }
  | { kind: "resize"; pointerId: number; id: string; handle: Handle; original: BoardObj; bounds: Bounds; changed: boolean }
  | { kind: "erase"; pointerId: number }
  | { kind: "laser"; pointerId: number };

type PendingImage = { file: File; url: string; width: number; height: number; name: string };

type TextEditorState = {
  id?: string;
  x: number;
  y: number;
  value: string;
  color: string;
  fontSize: number;
  title: string;
};

// ───────────────────────────── Константы ─────────────────────────────

const COLORS = ["#111827", "#ef4444", "#f59e0b", "#10b981", "#3b82f6", "#8b5cf6", "#ec4899", "#ffffff"];
const FILLS = ["transparent", "#fee2e2", "#fef3c7", "#dcfce7", "#dbeafe", "#ede9fe", "#fce7f3", "#f3f4f6"];
const SIZES = [2, 4, 8, 14, 22];
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 6;
const LASER_TTL = 850;
const PRESENCE_COLORS = ["#2563eb", "#db2777", "#059669", "#d97706", "#7c3aed", "#0891b2", "#dc2626", "#4f46e5"];

const SHAPE_KINDS: Array<{ kind: ShapeKind; label: string }> = [
  { kind: "rect", label: "Прямоугольник" },
  { kind: "roundRect", label: "Скруглённый прямоугольник" },
  { kind: "ellipse", label: "Овал" },
  { kind: "triangle", label: "Треугольник" },
  { kind: "diamond", label: "Ромб" },
  { kind: "pentagon", label: "Пятиугольник" },
  { kind: "hexagon", label: "Шестиугольник" },
  { kind: "star", label: "Звезда" },
  { kind: "arrowRight", label: "Стрелка вправо" },
  { kind: "arrowLeft", label: "Стрелка влево" },
  { kind: "line", label: "Линия" },
  { kind: "cloud", label: "Облако" },
  { kind: "bubble", label: "Облачко с текстом" },
  { kind: "heart", label: "Сердце" },
  { kind: "lightning", label: "Молния" },
  { kind: "cylinder", label: "Цилиндр" },
  { kind: "note", label: "Заметка" },
];

const TEXT_FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";

// ───────────────────────────── Утилиты ─────────────────────────────

function clampZoom(value: number) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
}

function newId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function clone<T>(value: T): T {
  if (typeof structuredClone === "function") {
    try { return structuredClone(value); } catch {}
  }
  return JSON.parse(JSON.stringify(value));
}

function normalizeRect(a: Point, b: Point, square = false): Bounds {
  let dx = b.x - a.x;
  let dy = b.y - a.y;
  if (square) {
    const m = Math.max(Math.abs(dx), Math.abs(dy));
    dx = (dx < 0 ? -1 : 1) * m;
    dy = (dy < 0 ? -1 : 1) * m;
  }
  return { x: Math.min(a.x, a.x + dx), y: Math.min(a.y, a.y + dy), w: Math.abs(dx), h: Math.abs(dy) };
}

function colorForUser(id: string) {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  return PRESENCE_COLORS[hash % PRESENCE_COLORS.length];
}

function resolveSrc(src: string) {
  if (/^(data:|blob:|https?:)/i.test(src)) return src;
  return `${API_URL}${src}`;
}

function isHexColor(value: string) {
  return /^#[0-9a-f]{6}$/i.test(value);
}

function withAlpha(hex: string, alpha: number) {
  if (!isHexColor(hex)) return hex;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// ── Изображения ──
const imageCache = new Map<string, { img: HTMLImageElement; failed: boolean }>();
let imageReadyCallback: (() => void) | null = null;

function getImageEntry(src: string) {
  let entry = imageCache.get(src);
  if (!entry) {
    const img = new Image();
    entry = { img, failed: false };
    imageCache.set(src, entry);
    img.onload = () => { imageReadyCallback?.(); };
    img.onerror = () => { if (entry) entry.failed = true; imageReadyCallback?.(); };
    if (!/^blob:/i.test(src)) img.crossOrigin = "anonymous";
    img.src = resolveSrc(src);
  }
  return entry;
}

function loadImageFileSize(file: File): Promise<{ width: number; height: number; url: string }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth || 800, height: img.naturalHeight || 600, url });
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("decode")); };
    img.src = url;
  });
}

// ── Измерение текста ──
let measureCtx: CanvasRenderingContext2D | null = null;
let hitCtx: CanvasRenderingContext2D | null = null;
function getMeasureCtx() {
  if (!measureCtx && typeof document !== "undefined") {
    measureCtx = document.createElement("canvas").getContext("2d");
  }
  return measureCtx;
}
function getHitCtx() {
  if (!hitCtx && typeof document !== "undefined") {
    hitCtx = document.createElement("canvas").getContext("2d");
  }
  return hitCtx;
}

function textFont(fontSize: number, weight = 500) {
  return `${weight} ${fontSize}px ${TEXT_FONT}`;
}

function measureTextBlock(text: string, fontSize: number) {
  const ctx = getMeasureCtx();
  const lines = text.split("\n");
  let width = 20;
  if (ctx) {
    ctx.font = textFont(fontSize);
    for (const line of lines) width = Math.max(width, ctx.measureText(line).width);
  }
  return {
    lines,
    w: Math.max(24, width + 14),
    h: Math.max(fontSize + 10, lines.length * fontSize * 1.25 + 10),
  };
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number) {
  const result: string[] = [];
  for (const paragraph of text.split("\n")) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (!words.length) { result.push(""); continue; }
    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth || !current) {
        current = candidate;
      } else {
        result.push(current);
        current = word;
      }
    }
    if (current) result.push(current);
  }
  return result.length ? result : [""];
}

// ── Геометрия фигур ──
function regularPolygon(cx: number, cy: number, rx: number, ry: number, sides: number, rotation = -Math.PI / 2) {
  const pts: Point[] = [];
  for (let i = 0; i < sides; i += 1) {
    const a = rotation + (i * Math.PI * 2) / sides;
    pts.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
  }
  return pts;
}

function buildShapePath(shape: ShapeKind, x: number, y: number, w: number, h: number): Path2D {
  const p = new Path2D();
  const cx = x + w / 2;
  const cy = y + h / 2;
  const r = Math.min(w, h) * 0.16;
  const poly = (pts: Point[]) => {
    pts.forEach((pt, i) => (i === 0 ? p.moveTo(pt.x, pt.y) : p.lineTo(pt.x, pt.y)));
    p.closePath();
  };
  switch (shape) {
    case "rect":
      p.rect(x, y, w, h);
      break;
    case "roundRect":
      p.moveTo(x + r, y);
      p.lineTo(x + w - r, y);
      p.quadraticCurveTo(x + w, y, x + w, y + r);
      p.lineTo(x + w, y + h - r);
      p.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      p.lineTo(x + r, y + h);
      p.quadraticCurveTo(x, y + h, x, y + h - r);
      p.lineTo(x, y + r);
      p.quadraticCurveTo(x, y, x + r, y);
      p.closePath();
      break;
    case "ellipse":
      p.ellipse(cx, cy, w / 2, h / 2, 0, 0, Math.PI * 2);
      break;
    case "triangle":
      poly([{ x: cx, y }, { x: x + w, y: y + h }, { x, y: y + h }]);
      break;
    case "diamond":
      poly([{ x: cx, y }, { x: x + w, y: cy }, { x: cx, y: y + h }, { x, y: cy }]);
      break;
    case "pentagon":
      poly(regularPolygon(cx, cy, w / 2, h / 2, 5));
      break;
    case "hexagon":
      poly(regularPolygon(cx, cy, w / 2, h / 2, 6));
      break;
    case "star": {
      const pts: Point[] = [];
      for (let i = 0; i < 10; i += 1) {
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const k = i % 2 === 0 ? 1 : 0.43;
        pts.push({ x: cx + Math.cos(a) * (w / 2) * k, y: cy + Math.sin(a) * (h / 2) * k });
      }
      poly(pts);
      break;
    }
    case "arrowRight":
      poly([
        { x, y: y + h * 0.28 }, { x: x + w * 0.58, y: y + h * 0.28 }, { x: x + w * 0.58, y },
        { x: x + w, y: cy }, { x: x + w * 0.58, y: y + h }, { x: x + w * 0.58, y: y + h * 0.72 },
        { x, y: y + h * 0.72 },
      ]);
      break;
    case "arrowLeft":
      poly([
        { x: x + w, y: y + h * 0.28 }, { x: x + w * 0.42, y: y + h * 0.28 }, { x: x + w * 0.42, y },
        { x, y: cy }, { x: x + w * 0.42, y: y + h }, { x: x + w * 0.42, y: y + h * 0.72 },
        { x: x + w, y: y + h * 0.72 },
      ]);
      break;
    case "line":
      p.moveTo(x, y + h);
      p.lineTo(x + w, y);
      break;
    case "cloud":
      p.moveTo(x + w * 0.24, y + h * 0.88);
      p.bezierCurveTo(x, y + h * 0.88, x - w * 0.02, y + h * 0.5, x + w * 0.18, y + h * 0.46);
      p.bezierCurveTo(x + w * 0.16, y + h * 0.12, x + w * 0.5, y + h * 0.02, x + w * 0.6, y + h * 0.3);
      p.bezierCurveTo(x + w * 0.82, y + h * 0.08, x + w * 1.06, y + h * 0.36, x + w * 0.84, y + h * 0.56);
      p.bezierCurveTo(x + w * 1.06, y + h * 0.76, x + w * 0.78, y + h * 0.98, x + w * 0.6, y + h * 0.88);
      p.closePath();
      break;
    case "bubble": {
      const bodyH = h * 0.78;
      const rr = Math.min(r, w * 0.2, bodyH * 0.3);
      p.moveTo(x + rr, y);
      p.lineTo(x + w - rr, y);
      p.quadraticCurveTo(x + w, y, x + w, y + rr);
      p.lineTo(x + w, y + bodyH - rr);
      p.quadraticCurveTo(x + w, y + bodyH, x + w - rr, y + bodyH);
      p.lineTo(x + w * 0.36, y + bodyH);
      p.lineTo(x + w * 0.14, y + h);
      p.lineTo(x + w * 0.19, y + bodyH);
      p.lineTo(x + rr, y + bodyH);
      p.quadraticCurveTo(x, y + bodyH, x, y + bodyH - rr);
      p.lineTo(x, y + rr);
      p.quadraticCurveTo(x, y, x + rr, y);
      p.closePath();
      break;
    }
    case "heart":
      p.moveTo(cx, y + h * 0.96);
      p.bezierCurveTo(x - w * 0.08, y + h * 0.58, x + w * 0.06, y + h * 0.0, cx, y + h * 0.28);
      p.bezierCurveTo(x + w * 0.94, y + h * 0.0, x + w * 1.08, y + h * 0.58, cx, y + h * 0.96);
      p.closePath();
      break;
    case "lightning":
      poly([
        { x: x + w * 0.58, y }, { x: x + w * 0.18, y: y + h * 0.56 }, { x: x + w * 0.46, y: y + h * 0.56 },
        { x: x + w * 0.36, y: y + h }, { x: x + w * 0.84, y: y + h * 0.4 }, { x: x + w * 0.54, y: y + h * 0.4 },
      ]);
      break;
    case "cylinder": {
      const ry = h * 0.13;
      p.ellipse(cx, y + ry, w / 2, ry, 0, 0, Math.PI * 2);
      p.moveTo(x, y + ry);
      p.lineTo(x, y + h - ry);
      p.ellipse(cx, y + h - ry, w / 2, ry, 0, Math.PI, 0, true);
      p.lineTo(x + w, y + ry);
      p.ellipse(cx, y + ry, w / 2, ry, 0, 0, Math.PI, true);
      p.closePath();
      p.moveTo(x, y + ry + (h - ry * 2) * 0.45);
      p.ellipse(cx, y + ry + (h - ry * 2) * 0.45, w / 2, ry, 0, 0, Math.PI, false);
      p.closePath();
      break;
    }
    case "note": {
      const fold = Math.min(w, h) * 0.22;
      p.moveTo(x, y);
      p.lineTo(x + w - fold, y);
      p.lineTo(x + w, y + fold);
      p.lineTo(x + w, y + h);
      p.lineTo(x, y + h);
      p.closePath();
      break;
    }
    default:
      p.rect(x, y, w, h);
  }
  return p;
}

function getBounds(o: BoardObj): Bounds {
  if (o.type === "stroke" || o.type === "highlighter") {
    if (!o.points.length) return { x: o.points[0]?.x || 0, y: o.points[0]?.y || 0, w: 0, h: 0 };
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const pad = Math.max(1, o.size / 2);
    for (const p of o.points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    return { x: minX - pad, y: minY - pad, w: Math.max(pad * 2, maxX - minX + pad * 2), h: Math.max(pad * 2, maxY - minY + pad * 2) };
  }
  const box = o as ShapeObj | ImageObj | TextObj;
  const x = Math.min(box.x, box.x + box.w);
  const y = Math.min(box.y, box.y + box.h);
  return { x, y, w: Math.abs(box.w), h: Math.abs(box.h) };
}

function distanceToSegment(p: Point, a: Point, b: Point) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function hitTestObject(o: BoardObj, p: Point, zoom: number, eraser = false): boolean {
  const slack = eraser ? 16 : 8;
  if (o.type === "stroke" || o.type === "highlighter") {
    if (!o.points.length) return false;
    const threshold = o.size / 2 + slack / zoom;
    if (o.points.length === 1) return Math.hypot(p.x - o.points[0].x, p.y - o.points[0].y) <= threshold;
    for (let i = 1; i < o.points.length; i += 1) {
      if (distanceToSegment(p, o.points[i - 1], o.points[i]) <= threshold) return true;
    }
    return false;
  }
  const b = getBounds(o);
  const pad = (eraser ? 10 : 4) / zoom;
  if (o.type === "image" || o.type === "text") {
    return p.x >= b.x - pad && p.x <= b.x + b.w + pad && p.y >= b.y - pad && p.y <= b.y + b.h + pad;
  }
  // shape
  const shape = o as ShapeObj;
  if (p.x < b.x - pad || p.x > b.x + b.w + pad || p.y < b.y - pad || p.y > b.y + b.h + pad) return false;
  const ctx = getHitCtx();
  if (!ctx) return true;
  const path = buildShapePath(shape.shape, b.x, b.y, b.w, b.h);
  const filled = shape.fill && shape.fill !== "transparent" && shape.fill !== "none";
  if (filled && ctx.isPointInPath(path, p.x, p.y)) return true;
  ctx.lineWidth = Math.max(shape.strokeWidth, 2) + slack / zoom;
  if (ctx.isPointInStroke(path, p.x, p.y)) return true;
  // Фигуры с заливкой удобнее хватать целиком (в т.ч. лазером/ластиком).
  if (filled && shape.shape !== "line") {
    if (shape.shape === "note" || shape.shape === "bubble") {
      const bodyBottom = shape.shape === "bubble" ? b.y + b.h * 0.78 : b.y + b.h;
      return p.x >= b.x - pad && p.x <= b.x + b.w + pad && p.y >= b.y - pad && p.y <= bodyBottom + pad;
    }
    return ctx.isPointInPath(path, p.x, p.y);
  }
  return false;
}

function translateObject<T extends BoardObj>(o: T, dx: number, dy: number): T {
  if (o.type === "stroke" || o.type === "highlighter") {
    return { ...o, points: o.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) } as T;
  }
  const box = o as ShapeObj | ImageObj | TextObj;
  return { ...box, x: box.x + dx, y: box.y + dy } as T;
}

function transformObject<T extends BoardObj>(o: T, oldB: Bounds, newB: Bounds): T {
  if (o.type === "stroke" || o.type === "highlighter") {
    const sx = oldB.w > 0.01 ? newB.w / oldB.w : 1;
    const sy = oldB.h > 0.01 ? newB.h / oldB.h : 1;
    return {
      ...o,
      points: o.points.map((p) => ({
        x: newB.x + (p.x - oldB.x) * sx,
        y: newB.y + (p.y - oldB.y) * sy,
      })),
    } as T;
  }
  if (o.type === "text") {
    const sx = oldB.w > 0.01 ? newB.w / oldB.w : 1;
    const sy = oldB.h > 0.01 ? newB.h / oldB.h : 1;
    return {
      ...o,
      x: newB.x,
      y: newB.y,
      w: newB.w,
      h: newB.h,
      fontSize: Math.max(8, Math.round(o.fontSize * Math.min(sx, sy) * 10) / 10),
    } as T;
  }
  const box = o as ShapeObj | ImageObj | TextObj;
  return { ...box, x: newB.x, y: newB.y, w: newB.w, h: newB.h } as T;
}

function resizedBounds(b: Bounds, handle: Handle, p: Point, min = 8): Bounds {
  let x1 = b.x, y1 = b.y, x2 = b.x + b.w, y2 = b.y + b.h;
  if (handle.includes("w")) x1 = p.x;
  if (handle.includes("e")) x2 = p.x;
  if (handle.includes("n")) y1 = p.y;
  if (handle.includes("s")) y2 = p.y;
  if (x2 - x1 < min) {
    if (handle.includes("w")) x1 = x2 - min;
    else x2 = x1 + min;
  }
  if (y2 - y1 < min) {
    if (handle.includes("n")) y1 = y2 - min;
    else y2 = y1 + min;
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

// ───────────────────────────── Отрисовка объектов ─────────────────────────────

function drawStrokePath(ctx: CanvasRenderingContext2D, points: Point[]) {
  if (!points.length) return;
  if (points.length === 1) {
    ctx.beginPath();
    ctx.arc(points[0].x, points[0].y, Math.max(0.5, ctx.lineWidth / 2), 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  if (points.length === 2) {
    ctx.lineTo(points[1].x, points[1].y);
  } else {
    for (let i = 1; i < points.length - 1; i += 1) {
      const mid = { x: (points[i].x + points[i + 1].x) / 2, y: (points[i].y + points[i + 1].y) / 2 };
      ctx.quadraticCurveTo(points[i].x, points[i].y, mid.x, mid.y);
    }
    const last = points[points.length - 1];
    ctx.lineTo(last.x, last.y);
  }
  ctx.stroke();
}

function drawShapeObject(ctx: CanvasRenderingContext2D, o: ShapeObj) {
  const b = getBounds(o);
  if (b.w <= 0 && b.h <= 0) return;
  const path = buildShapePath(o.shape, b.x, b.y, b.w, b.h);
  const filled = Boolean(o.fill) && o.fill !== "transparent" && o.fill !== "none";
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  const isLine = o.shape === "line";
  if (filled) {
    ctx.fillStyle = o.fill;
    ctx.fill(path);
  }
  if (!isLine || true) {
    ctx.strokeStyle = o.color;
    ctx.lineWidth = Math.max(1, o.strokeWidth);
    ctx.stroke(path);
  }
  if (o.shape === "note") {
    const fold = Math.min(b.w, b.h) * 0.22;
    ctx.beginPath();
    ctx.moveTo(b.x + b.w - fold, b.y);
    ctx.lineTo(b.x + b.w - fold, b.y + fold);
    ctx.lineTo(b.x + b.w, b.y + fold);
    ctx.strokeStyle = withAlpha(o.color, 0.55);
    ctx.lineWidth = Math.max(1, o.strokeWidth * 0.7);
    ctx.stroke();
  }
  if (o.text && o.text.trim()) {
    const padding = Math.min(b.w, b.h) * 0.1 + 4;
    const fontSize = Math.max(11, Math.min(26, Math.min(b.w, b.h) * 0.22));
    ctx.font = textFont(fontSize, 600);
    ctx.fillStyle = o.color;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    const maxWidth = Math.max(10, b.w - padding * 2);
    const lines = wrapText(ctx, o.text, maxWidth);
    const lineHeight = fontSize * 1.25;
    const areaBottom = o.shape === "bubble" ? b.y + b.h * 0.78 : b.y + b.h;
    const cy = (b.y + areaBottom) / 2;
    const startY = cy - ((lines.length - 1) * lineHeight) / 2;
    lines.forEach((line, i) => ctx.fillText(line, b.x + b.w / 2, startY + i * lineHeight));
    ctx.textAlign = "start";
  }
  ctx.restore();
}

function drawTextObject(ctx: CanvasRenderingContext2D, o: TextObj) {
  const lines = o.text.split("\n");
  ctx.save();
  ctx.font = textFont(o.fontSize, 500);
  ctx.fillStyle = o.color;
  ctx.textBaseline = "top";
  lines.forEach((line, i) => ctx.fillText(line, o.x + 7, o.y + 6 + i * o.fontSize * 1.25));
  ctx.restore();
}

function drawImageObject(ctx: CanvasRenderingContext2D, o: ImageObj) {
  const b = getBounds(o);
  const entry = getImageEntry(o.src);
  if (entry.img.complete && entry.img.naturalWidth > 0) {
    ctx.save();
    try { ctx.drawImage(entry.img, b.x, b.y, b.w, b.h); } catch {}
    ctx.restore();
    return;
  }
  ctx.save();
  ctx.fillStyle = entry.failed ? "#fee2e2" : "#f1f5f9";
  ctx.strokeStyle = entry.failed ? "#ef4444" : "#cbd5e1";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.rect(b.x, b.y, b.w, b.h);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = entry.failed ? "#b91c1c" : "#64748b";
  ctx.font = textFont(Math.max(11, Math.min(16, b.h * 0.14)), 600);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(entry.failed ? "Не удалось загрузить" : "Загрузка…", b.x + b.w / 2, b.y + b.h / 2, Math.max(20, b.w - 12));
  ctx.restore();
}

function drawObject(ctx: CanvasRenderingContext2D, o: BoardObj) {
  if (o.type === "stroke") {
    ctx.save();
    ctx.strokeStyle = o.color;
    ctx.fillStyle = o.color;
    ctx.lineWidth = Math.max(0.5, o.size);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    drawStrokePath(ctx, o.points);
    ctx.restore();
    return;
  }
  if (o.type === "highlighter") {
    ctx.save();
    ctx.globalAlpha = 0.32;
    ctx.globalCompositeOperation = "multiply";
    ctx.strokeStyle = o.color === "#ffffff" ? "#facc15" : o.color;
    ctx.fillStyle = o.color === "#ffffff" ? "#facc15" : o.color;
    ctx.lineWidth = Math.max(6, o.size);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    drawStrokePath(ctx, o.points);
    ctx.restore();
    return;
  }
  if (o.type === "shape") {
    drawShapeObject(ctx, o);
    return;
  }
  if (o.type === "image") {
    drawImageObject(ctx, o);
    return;
  }
  if (o.type === "text") {
    drawTextObject(ctx, o);
  }
}

// ───────────────────────────── Иконки фигур ─────────────────────────────

function ShapePreview({ kind }: { kind: ShapeKind }) {
  const stroke = "currentColor";
  const common = { fill: "none", stroke, strokeWidth: 1.7, strokeLinejoin: "round" as const, strokeLinecap: "round" as const };
  const poly = (pts: Array<[number, number]>) => <polygon points={pts.map((p) => p.join(",")).join(" ")} {...common} />;
  switch (kind) {
    case "rect": return <svg viewBox="0 0 24 24" className="w-5 h-5"><rect x="4" y="6" width="16" height="12" rx="1" {...common} /></svg>;
    case "roundRect": return <svg viewBox="0 0 24 24" className="w-5 h-5"><rect x="3" y="6" width="18" height="12" rx="4" {...common} /></svg>;
    case "ellipse": return <svg viewBox="0 0 24 24" className="w-5 h-5"><ellipse cx="12" cy="12" rx="8" ry="6" {...common} /></svg>;
    case "triangle": return <svg viewBox="0 0 24 24" className="w-5 h-5">{poly([[12, 4], [21, 19], [3, 19]])}</svg>;
    case "diamond": return <svg viewBox="0 0 24 24" className="w-5 h-5">{poly([[12, 3], [21, 12], [12, 21], [3, 12]])}</svg>;
    case "pentagon": return <svg viewBox="0 0 24 24" className="w-5 h-5">{poly([[12, 3], [21, 9.5], [17.5, 20], [6.5, 20], [3, 9.5]])}</svg>;
    case "hexagon": return <svg viewBox="0 0 24 24" className="w-5 h-5">{poly([[7, 4], [17, 4], [21, 12], [17, 20], [7, 20], [3, 12]])}</svg>;
    case "star": return <svg viewBox="0 0 24 24" className="w-5 h-5">{poly([[12, 3], [14.7, 9], [21, 9.6], [16.3, 14], [17.6, 20.3], [12, 17.3], [6.4, 20.3], [7.7, 14], [3, 9.6], [9.3, 9]])}</svg>;
    case "arrowRight": return <svg viewBox="0 0 24 24" className="w-5 h-5">{poly([[3, 9], [13, 9], [13, 5], [21, 12], [13, 19], [13, 15], [3, 15]])}</svg>;
    case "arrowLeft": return <svg viewBox="0 0 24 24" className="w-5 h-5">{poly([[21, 9], [11, 9], [11, 5], [3, 12], [11, 19], [11, 15], [21, 15]])}</svg>;
    case "line": return <svg viewBox="0 0 24 24" className="w-5 h-5"><line x1="4" y1="19" x2="20" y2="5" {...common} /></svg>;
    case "cloud": return <svg viewBox="0 0 24 24" className="w-5 h-5"><path d="M7 18a4 4 0 0 1-.6-7.95A5 5 0 0 1 16 8.5a4.5 4.5 0 0 1 2.6 8.2A4 4 0 0 1 16.5 18Z" {...common} /></svg>;
    case "bubble": return <svg viewBox="0 0 24 24" className="w-5 h-5"><path d="M5 4h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-6l-4 4v-4H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z" {...common} /></svg>;
    case "heart": return <svg viewBox="0 0 24 24" className="w-5 h-5"><path d="M12 20s-7-4.4-7-9.3A4.2 4.2 0 0 1 12 8a4.2 4.2 0 0 1 7 2.7C19 15.6 12 20 12 20Z" {...common} /></svg>;
    case "lightning": return <svg viewBox="0 0 24 24" className="w-5 h-5">{poly([[14, 3], [6, 13], [11, 13], [9, 21], [18, 10], [13, 10]])}</svg>;
    case "cylinder": return <svg viewBox="0 0 24 24" className="w-5 h-5"><ellipse cx="12" cy="6" rx="7" ry="3" {...common} /><path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6" {...common} /><path d="M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3" {...common} /></svg>;
    case "note": return <svg viewBox="0 0 24 24" className="w-5 h-5"><path d="M4 4h11l5 5v11H4Z" {...common} /><path d="M15 4v5h5" {...common} /></svg>;
    default: return null;
  }
}

// ───────────────────────────── Компонент ─────────────────────────────

export default function BoardPage() {
  const params = useParams<{ id: string }>();
  const boardId = params?.id;
  const { user } = useAuth();

  const [board, setBoard] = useState<Board | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [tokenReady, setTokenReady] = useState(false);

  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState("#111827");
  const [size, setSize] = useState(4);
  const [shapeKind, setShapeKind] = useState<ShapeKind>("rect");
  const [fill, setFill] = useState("transparent");
  const [zoomUi, setZoomUi] = useState(1);
  const [isPanning, setIsPanning] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const [selectedId, setSelectedIdState] = useState<string | null>(null);
  const [toast, setToast] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [textEditor, setTextEditor] = useState<TextEditorState | null>(null);
  const [pendingImage, setPendingImage] = useState<PendingImage | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [online, setOnline] = useState<Array<{ user_id: string; name: string }>>([]);

  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const textAreaRef = useRef<HTMLTextAreaElement | null>(null);

  const objectsRef = useRef<BoardObj[]>([]);
  const liveStrokesRef = useRef<Map<string, StrokeObj>>(new Map());
  const currentStrokeRef = useRef<StrokeObj | null>(null);
  const interactionRef = useRef<Interaction | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  const hoverIdRef = useRef<string | null>(null);
  const remotePresenceRef = useRef<Map<string, RemotePresence>>(new Map());
  const laserTrailsRef = useRef<Map<string, LaserTrail>>(new Map());
  const laserSendBufRef = useRef<{ points: Point[]; last: number }>({ points: [], last: 0 });
  const undoStackRef = useRef<UndoEntry[]>([]);
  const unsavedRef = useRef<Set<string>>(new Set());
  const lastMutationRef = useRef(0);

  const camRef = useRef({ zoom: 1, panX: 0, panY: 0 });
  const viewRef = useRef({ w: 0, h: 0, dpr: 1 });
  const pointerWorldRef = useRef<Point | null>(null);
  const lastScreenRef = useRef<Point | null>(null);
  const toolRef = useRef<Tool>("pen");
  const colorRef = useRef("#111827");
  const sizeRef = useRef(4);
  const shapeKindRef = useRef<ShapeKind>("rect");
  const fillRef = useRef("transparent");
  const pendingImageRef = useRef<PendingImage | null>(null);
  const textEditorOpenRef = useRef(false);
  const selfIdRef = useRef<string | null>(null);
  const textEditorRef = useRef<TextEditorState | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const disposedRef = useRef(false);
  const handlerRef = useRef<(event: MessageEvent) => void>(() => {});
  const lastPongRef = useRef(0);
  const lastPresenceSentRef = useRef(0);

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirtyRef = useRef(true);
  const rafRef = useRef<number | null>(null);
  const drawSceneRef = useRef<() => void>(() => {});
  const tickRef = useRef<() => void>(() => {});
  const undoRef = useRef<() => void>(() => {});

  const spaceRef = useRef(false);
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{ startDist: number; startZoom: number; startPan: Point; startMid: Point } | null>(null);
  const multiTouchRef = useRef(false);
  const panDragRef = useRef<{ pointerId: number; startX: number; startY: number; startPan: Point } | null>(null);

  // Синхронизация состояния с refs для обработчиков и canvas-цикла.
  useEffect(() => { toolRef.current = tool; }, [tool]);
  useEffect(() => { colorRef.current = color; }, [color]);
  useEffect(() => { sizeRef.current = size; }, [size]);
  useEffect(() => { shapeKindRef.current = shapeKind; }, [shapeKind]);
  useEffect(() => { fillRef.current = fill; }, [fill]);
  useEffect(() => { selfIdRef.current = user?.id || null; }, [user?.id]);
  useEffect(() => { pendingImageRef.current = pendingImage; }, [pendingImage]);
  useEffect(() => { textEditorOpenRef.current = Boolean(textEditor); textEditorRef.current = textEditor; }, [textEditor]);

  useEffect(() => {
    setToken(new URLSearchParams(window.location.search).get("token"));
    setTokenReady(true);
  }, []);

  const showToast = useCallback((text: string) => {
    setToast(text);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(""), 2800);
  }, []);

  const sendSocket = useCallback((payload: Record<string, unknown>) => {
    const socket = wsRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) {
      try { socket.send(JSON.stringify(payload)); } catch {}
    }
  }, []);

  const requestDraw = useCallback(() => {
    dirtyRef.current = true;
    if (rafRef.current == null) {
      rafRef.current = requestAnimationFrame(() => tickRef.current());
    }
  }, []);

  const sendPresence = useCallback((force = false) => {
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    const now = performance.now();
    if (!force && now - lastPresenceSentRef.current < 50) return;
    const world = pointerWorldRef.current;
    if (!world && !force) return;
    lastPresenceSentRef.current = now;
    const inter = interactionRef.current;
    const drawing = Boolean(world) && Boolean(inter && (inter.kind === "stroke" || inter.kind === "shape" || inter.kind === "image" || inter.kind === "erase"))
      || textEditorOpenRef.current;
    try {
      socket.send(JSON.stringify({
        type: "presence",
        x: world ? world.x : null,
        y: world ? world.y : null,
        tool: toolRef.current,
        drawing,
        color: colorRef.current,
      }));
    } catch {}
  }, []);

  const setSelected = useCallback((id: string | null) => {
    selectedIdRef.current = id;
    setSelectedIdState(id);
    requestDraw();
  }, [requestDraw]);

  const pushUndo = useCallback((entry: UndoEntry) => {
    undoStackRef.current.push(entry);
    if (undoStackRef.current.length > 120) undoStackRef.current.shift();
    setCanUndo(true);
  }, []);

  const refreshOnline = useCallback(() => {
    const names = new Map<string, string>();
    remotePresenceRef.current.forEach((p) => names.set(p.user_id, p.name || "Участник"));
    const next = Array.from(names, ([user_id, name]) => ({ user_id, name }));
    setOnline((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
  }, []);

  // ── Сохранение ──
  const saveBoard = useCallback(async () => {
    if (!boardId) return;
    setSaving(true);
    const idsSnapshot = objectsRef.current.map((item) => item.id);
    try {
      const res = await apiFetch(`/boards/${boardId}/data`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data: { objects: objectsRef.current } }),
      });
      if (res.ok) {
        for (const id of idsSnapshot) {
          if (objectsRef.current.some((item) => item.id === id)) unsavedRef.current.delete(id);
        }
        setSaved(true);
        if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
        savedTimerRef.current = setTimeout(() => setSaved(false), 1600);
      } else {
        showToast("Не удалось сохранить доску");
      }
    } catch {
      showToast("Нет связи с сервером — доска не сохранена");
    } finally {
      setSaving(false);
    }
  }, [boardId, showToast]);

  const scheduleSave = useCallback(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => { void saveBoard(); }, 700);
  }, [saveBoard]);

  const cancelPendingImage = useCallback(() => {
    const pending = pendingImageRef.current;
    if (pending) URL.revokeObjectURL(pending.url);
    pendingImageRef.current = null;
    setPendingImage(null);
  }, []);

  const chooseTool = useCallback((next: Tool) => {
    if (next !== "image" && pendingImageRef.current) cancelPendingImage();
    toolRef.current = next;
    setTool(next);
    if (next !== "select") setSelected(null);
    hoverIdRef.current = null;
    requestDraw();
    sendPresence(true);
  }, [cancelPendingImage, requestDraw, sendPresence, setSelected]);

  const deleteObject = useCallback((id: string, withUndo = true) => {
    const index = objectsRef.current.findIndex((o) => o.id === id);
    if (index === -1) return false;
    const [removed] = objectsRef.current.splice(index, 1);
    liveStrokesRef.current.delete(id);
    if (selectedIdRef.current === id) setSelected(null);
    if (hoverIdRef.current === id) hoverIdRef.current = null;
    if (withUndo) pushUndo({ kind: "delete", objects: [clone(removed)] });
    unsavedRef.current.delete(id);
    lastMutationRef.current = Date.now();
    sendSocket({ type: "delete", ids: [id] });
    scheduleSave();
    requestDraw();
    return true;
  }, [pushUndo, requestDraw, scheduleSave, sendSocket, setSelected]);

  // ── Undo ──
  const undo = useCallback(() => {
    const entry = undoStackRef.current.pop();
    if (!entry) return;
    setCanUndo(undoStackRef.current.length > 0);
    lastMutationRef.current = Date.now();
    if (entry.kind === "add") {
      const ids = new Set(entry.ids);
      objectsRef.current = objectsRef.current.filter((o) => !ids.has(o.id));
      if (selectedIdRef.current && ids.has(selectedIdRef.current)) setSelected(null);
      sendSocket({ type: "delete", ids: Array.from(ids) });
      for (const id of ids) unsavedRef.current.delete(id);
    } else if (entry.kind === "delete") {
      for (const obj of entry.objects) {
        const copy = clone(obj);
        if (!objectsRef.current.some((o) => o.id === copy.id)) objectsRef.current.push(copy);
        unsavedRef.current.add(copy.id);
        sendSocket({ type: "object", object: copy });
      }
    } else if (entry.kind === "update") {
      const index = objectsRef.current.findIndex((o) => o.id === entry.before.id);
      if (index !== -1) {
        const restored = clone(entry.before);
        objectsRef.current[index] = restored;
        unsavedRef.current.add(restored.id);
        sendSocket({ type: "object", object: restored });
      }
    } else if (entry.kind === "clear") {
      objectsRef.current = entry.objects.map((obj) => clone(obj));
      for (const obj of objectsRef.current) {
        unsavedRef.current.add(obj.id);
        sendSocket({ type: "object", object: obj });
      }
    }
    scheduleSave();
    requestDraw();
    sendPresence(true);
  }, [requestDraw, scheduleSave, sendPresence, sendSocket, setSelected]);
  undoRef.current = undo;

  // ── Отрисовка сцены ──
  function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
    ctx.closePath();
  }

  function pruneLaser(now: number): boolean {
    let any = false;
    laserTrailsRef.current.forEach((trail, key) => {
      trail.points = trail.points.filter((p) => now - p.t < LASER_TTL);
      if (!trail.points.length) laserTrailsRef.current.delete(key);
      else any = true;
    });
    return any;
  }

  function drawScene() {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    const view = viewRef.current;
    if (!canvas || !ctx || !view.w || !view.h) return;
    const dpr = view.dpr;
    const w = view.w;
    const h = view.h;
    const { zoom, panX, panY } = camRef.current;
    const now = performance.now();

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);

    // Бесконечная сетка точек.
    let step = 32;
    while (step * zoom < 26) step *= 2;
    while (step * zoom > 90) step /= 2;
    const wx0 = -(w / 2 + panX) / zoom;
    const wx1 = (w / 2 - panX) / zoom;
    const wy0 = -(h / 2 + panY) / zoom;
    const wy1 = (h / 2 - panY) / zoom;
    ctx.fillStyle = "rgba(148,163,184,0.42)";
    const startX = Math.ceil(wx0 / step) * step;
    const startY = Math.ceil(wy0 / step) * step;
    for (let x = startX; x <= wx1; x += step) {
      const sx = x * zoom + panX + w / 2;
      for (let y = startY; y <= wy1; y += step) {
        const sy = y * zoom + panY + h / 2;
        ctx.fillRect(sx - 0.8, sy - 0.8, 1.6, 1.6);
      }
    }

    // Мир: объекты, живые штрихи, черновики.
    ctx.save();
    ctx.translate(w / 2 + panX, h / 2 + panY);
    ctx.scale(zoom, zoom);

    for (const obj of objectsRef.current) drawObject(ctx, obj);
    for (const live of liveStrokesRef.current.values()) drawObject(ctx, live);

    const inter = interactionRef.current;
    if (inter?.kind === "stroke") drawObject(ctx, inter.stroke);
    if (inter?.kind === "shape") {
      const d = inter.draft;
      if (d.w > 0 || d.h > 0) {
        ctx.save();
        drawShapeObject(ctx, d);
        ctx.restore();
      }
    }
    if (inter?.kind === "image") {
      const r = inter.rect;
      const pending = pendingImageRef.current;
      if (pending && r.w > 0 && r.h > 0) {
        ctx.save();
        drawImageObject(ctx, { id: "draft", type: "image", x: r.x, y: r.y, w: r.w, h: r.h, src: pending.url, name: pending.name });
        ctx.strokeStyle = "#2563eb";
        ctx.lineWidth = 1.5 / zoom;
        ctx.setLineDash([6 / zoom, 4 / zoom]);
        ctx.strokeRect(r.x, r.y, r.w, r.h);
        ctx.restore();
      }
    }

    const hoverId = hoverIdRef.current;
    if (hoverId && toolRef.current === "eraser") {
      const hovered = objectsRef.current.find((o) => o.id === hoverId);
      if (hovered) {
        const b = getBounds(hovered);
        ctx.save();
        ctx.fillStyle = "rgba(239,68,68,0.2)";
        ctx.fillRect(b.x - 2 / zoom, b.y - 2 / zoom, b.w + 4 / zoom, b.h + 4 / zoom);
        ctx.strokeStyle = "#ef4444";
        ctx.lineWidth = 2 / zoom;
        ctx.setLineDash([6 / zoom, 4 / zoom]);
        ctx.strokeRect(b.x - 4 / zoom, b.y - 4 / zoom, b.w + 8 / zoom, b.h + 8 / zoom);
        ctx.restore();
      }
    }

    const sel = selectedIdRef.current ? objectsRef.current.find((o) => o.id === selectedIdRef.current) : null;
    if (sel) {
      const b = getBounds(sel);
      const margin = 5 / zoom;
      ctx.save();
      ctx.strokeStyle = "#2563eb";
      ctx.lineWidth = 1.5 / zoom;
      ctx.setLineDash([5 / zoom, 4 / zoom]);
      ctx.strokeRect(b.x - margin, b.y - margin, b.w + margin * 2, b.h + margin * 2);
      ctx.restore();
    }
    ctx.restore();

    // Экранные оверлеи: ручки выделения.
    if (sel) {
      const b = getBounds(sel);
      const margin = 5 / zoom;
      const corners = [
        { x: b.x - margin, y: b.y - margin },
        { x: b.x + b.w + margin, y: b.y - margin },
        { x: b.x - margin, y: b.y + b.h + margin },
        { x: b.x + b.w + margin, y: b.y + b.h + margin },
      ];
      for (const corner of corners) {
        const sx = corner.x * zoom + panX + w / 2;
        const sy = corner.y * zoom + panY + h / 2;
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = "#2563eb";
        ctx.lineWidth = 2;
        roundRectPath(ctx, sx - 5, sy - 5, 10, 10, 3);
        ctx.fill();
        ctx.stroke();
      }
    }

    // Свой курсор-ластик.
    if (toolRef.current === "eraser" && lastScreenRef.current) {
      const { x, y } = lastScreenRef.current;
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, 16, 0, Math.PI * 2);
      ctx.fillStyle = hoverId ? "rgba(239,68,68,0.18)" : "rgba(255,255,255,0.35)";
      ctx.fill();
      ctx.strokeStyle = "#ef4444";
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.restore();
    }

    // Лазер: красная исчезающая полоса.
    laserTrailsRef.current.forEach((trail) => {
      const pts = trail.points;
      if (!pts.length) return;
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      if (pts.length === 1) {
        const age = now - pts[0].t;
        const alpha = Math.max(0, 1 - age / LASER_TTL);
        const sx = pts[0].x * zoom + panX + w / 2;
        const sy = pts[0].y * zoom + panY + h / 2;
        ctx.fillStyle = `rgba(239,68,68,${alpha})`;
        ctx.beginPath();
        ctx.arc(sx, sy, 2 + 4 * alpha, 0, Math.PI * 2);
        ctx.fill();
        return;
      }
      for (let i = 1; i < pts.length; i += 1) {
        const a = pts[i - 1];
        const b = pts[i];
        const age = now - (a.t + b.t) / 2;
        const alpha = Math.max(0, 1 - age / LASER_TTL);
        if (alpha <= 0) continue;
        const ax = a.x * zoom + panX + w / 2;
        const ay = a.y * zoom + panY + h / 2;
        const bx = b.x * zoom + panX + w / 2;
        const by = b.y * zoom + panY + h / 2;
        ctx.strokeStyle = `rgba(239,68,68,${alpha})`;
        ctx.lineWidth = 2 + 4.5 * alpha;
        ctx.shadowColor = "rgba(239,68,68,0.85)";
        ctx.shadowBlur = 9 * alpha;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
      }
      ctx.restore();
    });

    // Курсоры и подписи участников.
    const selfId = selfIdRef.current;
    remotePresenceRef.current.forEach((p) => {
      if (p.user_id === selfId || p.x == null || p.y == null) return;
      const sx = p.x * zoom + panX + w / 2;
      const sy = p.y * zoom + panY + h / 2;
      if (sx < -120 || sx > w + 120 || sy < -80 || sy > h + 80) return;
      const userColor = colorForUser(p.user_id);
      const drawColor = p.color && p.color !== "#ffffff" ? p.color : userColor;
      ctx.save();
      if (p.tool === "eraser") {
        ctx.beginPath();
        ctx.arc(sx, sy, 15, 0, Math.PI * 2);
        ctx.strokeStyle = drawColor;
        ctx.lineWidth = 2.2;
        ctx.stroke();
        ctx.fillStyle = withAlpha(drawColor, 0.14);
        ctx.fill();
      } else if (p.tool === "highlighter") {
        ctx.beginPath();
        ctx.arc(sx, sy, 9, 0, Math.PI * 2);
        ctx.fillStyle = withAlpha(drawColor, 0.3);
        ctx.fill();
        ctx.strokeStyle = drawColor;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      } else if (p.tool === "laser") {
        ctx.beginPath();
        ctx.arc(sx, sy, 5, 0, Math.PI * 2);
        ctx.fillStyle = "#ef4444";
        ctx.shadowColor = "#ef4444";
        ctx.shadowBlur = 10;
        ctx.fill();
        ctx.shadowBlur = 0;
      } else {
        // Указатель-стрелка.
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx + 4, sy + 15);
        ctx.lineTo(sx + 8, sy + 10);
        ctx.lineTo(sx + 14, sy + 9);
        ctx.closePath();
        ctx.fillStyle = drawColor;
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.4;
        ctx.fill();
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(sx, sy, 2.5, 0, Math.PI * 2);
        ctx.fillStyle = "#ffffff";
        ctx.fill();
      }

      const pulse = p.drawing ? 0.6 + 0.4 * Math.abs(Math.sin(now / 180)) : 1;
      const label = p.drawing ? `${p.name} · пишет…` : p.name;
      ctx.font = textFont(11, 600);
      const textW = ctx.measureText(label).width;
      const dotW = p.drawing ? 11 : 0;
      const pillW = textW + dotW + 16;
      const pillH = 21;
      let px = sx + 12;
      let py = sy - 28;
      if (px + pillW > w - 4) px = sx - 12 - pillW;
      if (py < 4) py = sy + 16;
      if (px < 4) px = 4;
      ctx.globalAlpha = pulse;
      ctx.fillStyle = p.drawing ? userColor : "rgba(17,24,39,0.86)";
      roundRectPath(ctx, px, py, pillW, pillH, 8);
      ctx.fill();
      ctx.globalAlpha = 1;
      if (p.drawing) {
        ctx.beginPath();
        ctx.arc(px + 9, py + pillH / 2, 2.6, 0, Math.PI * 2);
        ctx.fillStyle = "#ffffff";
        ctx.fill();
      }
      ctx.fillStyle = "#ffffff";
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      ctx.fillText(label, px + 7 + dotW, py + pillH / 2 + 0.5);
      ctx.restore();
    });

    // Подпись возле собственного курсора: ник и статус «пишет…».
    const ownWorld = pointerWorldRef.current;
    const ownId = selfIdRef.current;
    if (ownWorld && ownId && toolRef.current !== "hand") {
      const sx = ownWorld.x * zoom + panX + w / 2;
      const sy = ownWorld.y * zoom + panY + h / 2;
      if (sx >= -40 && sx <= w + 40 && sy >= -40 && sy <= h + 40) {
        const ownName = remotePresenceRef.current.get(ownId)?.name
          || user?.username || user?.email || "Вы";
        const ownInter = interactionRef.current;
        const ownDrawing = Boolean(ownInter && (ownInter.kind === "stroke" || ownInter.kind === "shape" || ownInter.kind === "image" || ownInter.kind === "erase"))
          || textEditorOpenRef.current;
        const ownLabel = ownDrawing ? `${ownName} · пишет…` : ownName;
        const ownColor = colorForUser(ownId);
        ctx.save();
        ctx.font = textFont(11, 600);
        const tw = ctx.measureText(ownLabel).width;
        const dotW = ownDrawing ? 11 : 0;
        const pw = tw + dotW + 16;
        const ph = 21;
        let px = sx + 14;
        let py = sy + 16;
        if (px + pw > w - 4) px = sx - 14 - pw;
        if (py + ph > h - 4) py = sy - 28;
        if (px < 4) px = 4;
        const pulse = ownDrawing ? 0.65 + 0.35 * Math.abs(Math.sin(now / 180)) : 1;
        ctx.globalAlpha = pulse;
        ctx.fillStyle = ownColor;
        roundRectPath(ctx, px, py, pw, ph, 8);
        ctx.fill();
        ctx.globalAlpha = 1;
        if (ownDrawing) {
          ctx.beginPath();
          ctx.arc(px + 9, py + ph / 2, 2.6, 0, Math.PI * 2);
          ctx.fillStyle = "#ffffff";
          ctx.fill();
        }
        ctx.fillStyle = "#ffffff";
        ctx.textBaseline = "middle";
        ctx.textAlign = "left";
        ctx.fillText(ownLabel, px + 7 + dotW, py + ph / 2 + 0.5);
        ctx.restore();
      }
    }
  }
  drawSceneRef.current = drawScene;

  // rAF-цикл: рисует по требованию и анимирует лазер/пульс «пишет…».
  tickRef.current = () => {
    rafRef.current = null;
    const now = performance.now();
    const hasLaser = pruneLaser(now);
    let hasDrawingPresence = false;
    const selfId = selfIdRef.current;
    remotePresenceRef.current.forEach((p) => {
      if (p.user_id !== selfId && p.drawing) hasDrawingPresence = true;
    });
    if (dirtyRef.current || hasLaser || hasDrawingPresence) {
      dirtyRef.current = false;
      drawSceneRef.current();
    }
    if (hasLaser || hasDrawingPresence) {
      if (rafRef.current == null) rafRef.current = requestAnimationFrame(() => tickRef.current());
    }
  };

  useEffect(() => {
    imageReadyCallback = requestDraw;
    return () => { imageReadyCallback = null; };
  }, [requestDraw]);

  // ── Загрузка доски ──
  const normalizeObjects = (data?: BoardData | null): BoardObj[] => {
    if (!data) return [];
    if (Array.isArray(data.objects)) return data.objects.slice();
    if (Array.isArray(data.strokes)) {
      return data.strokes.map((s) => ({ ...s, type: s.type || "stroke" } as StrokeObj));
    }
    return [];
  };

  const loadBoard = useCallback(async () => {
    if (!boardId || !tokenReady) return;
    setLoading(true);
    const query = token ? `?token=${encodeURIComponent(token)}` : "";
    try {
      const res = await apiFetch(`/boards/${boardId}${query}`);
      if (res.ok) {
        const data: Board = await res.json();
        setError("");
        setBoard(data);
        objectsRef.current = normalizeObjects(data.data);
        liveStrokesRef.current.clear();
        currentStrokeRef.current = null;
        interactionRef.current = null;
        unsavedRef.current.clear();
        undoStackRef.current = [];
        setCanUndo(false);
        selectedIdRef.current = null;
        setSelectedIdState(null);
        camRef.current = { zoom: 1, panX: 0, panY: 0 };
        setZoomUi(1);
        requestDraw();
      } else {
        const payload = await res.json().catch(() => ({}));
        setError(payload.detail || "Нет доступа к доске");
      }
    } catch {
      setError("Нет связи с сервером");
    }
    setLoading(false);
  }, [boardId, token, tokenReady, requestDraw]);

  useEffect(() => { void loadBoard(); }, [loadBoard]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  // ── Realtime ──
  const handleSocketMessage = (event: MessageEvent) => {
    let payload: any;
    try {
      payload = JSON.parse(event.data);
    } catch {
      return;
    }
    lastPongRef.current = Date.now();

    if (payload.type === "snapshot") {
      const remote = normalizeObjects({ objects: Array.isArray(payload.objects) ? payload.objects : [] });
      const remoteIds = new Set(remote.map((o) => o.id));
      const localOnly = objectsRef.current.filter((o) => unsavedRef.current.has(o.id) && !remoteIds.has(o.id));
      objectsRef.current = [...remote, ...localOnly];
      liveStrokesRef.current.clear();
      if (selectedIdRef.current && !objectsRef.current.some((o) => o.id === selectedIdRef.current)) setSelected(null);
      if (hoverIdRef.current && !objectsRef.current.some((o) => o.id === hoverIdRef.current)) hoverIdRef.current = null;
      requestDraw();
      return;
    }

    if (payload.type === "presence_list" && Array.isArray(payload.users)) {
      const map = new Map<string, RemotePresence>();
      for (const p of payload.users as RemotePresence[]) {
        if (p && p.user_id) map.set(p.user_id, p);
      }
      remotePresenceRef.current = map;
      refreshOnline();
      requestDraw();
      return;
    }

    if (payload.type === "presence" && payload.user_id) {
      remotePresenceRef.current.set(payload.user_id, {
        user_id: payload.user_id,
        name: payload.name || "Участник",
        x: typeof payload.x === "number" ? payload.x : null,
        y: typeof payload.y === "number" ? payload.y : null,
        tool: payload.tool || "pen",
        drawing: Boolean(payload.drawing),
        color: payload.color,
      });
      refreshOnline();
      requestDraw();
      return;
    }

    if (payload.type === "leave" && payload.user_id) {
      remotePresenceRef.current.delete(payload.user_id);
      refreshOnline();
      requestDraw();
      return;
    }

    if (payload.type === "laser" && Array.isArray(payload.points)) {
      if (payload.sender && payload.sender === selfIdRef.current) return;
      const key = `u:${payload.sender || "anon"}`;
      let trail = laserTrailsRef.current.get(key);
      if (!trail) {
        trail = { points: [], color: "#ef4444" };
        laserTrailsRef.current.set(key, trail);
      }
      const t = performance.now();
      for (const pt of payload.points as Point[]) {
        if (typeof pt?.x === "number" && typeof pt?.y === "number") trail.points.push({ x: pt.x, y: pt.y, t });
      }
      requestDraw();
      return;
    }

    if (payload.type === "stroke_live" && payload.stroke) {
      const incoming = payload.stroke as Partial<StrokeObj>;
      const id = incoming.id;
      if (!id || !Array.isArray(incoming.points) || !incoming.points.length) return;
      let live = liveStrokesRef.current.get(id);
      if (!live) {
        live = {
          id,
          type: incoming.type === "highlighter" ? "highlighter" : "stroke",
          color: incoming.color || "#111827",
          size: incoming.size || 4,
          points: [],
        };
        liveStrokesRef.current.set(id, live);
      }
      for (const point of incoming.points) live.points.push(point);
      requestDraw();
      return;
    }

    if (payload.type === "stroke_cancel" && payload.id) {
      if (liveStrokesRef.current.delete(payload.id)) requestDraw();
      return;
    }

    if (payload.type === "object" && payload.object) {
      const obj = clone(payload.object as BoardObj);
      if (!obj?.id) return;
      liveStrokesRef.current.delete(obj.id);
      const index = objectsRef.current.findIndex((item) => item.id === obj.id);
      if (index === -1) objectsRef.current.push(obj);
      else objectsRef.current[index] = obj;
      requestDraw();
      return;
    }

    if (payload.type === "delete" && Array.isArray(payload.ids)) {
      const ids = new Set<string>(payload.ids);
      if (!ids.size) return;
      objectsRef.current = objectsRef.current.filter((o) => !ids.has(o.id));
      ids.forEach((id) => liveStrokesRef.current.delete(id));
      if (selectedIdRef.current && ids.has(selectedIdRef.current)) setSelected(null);
      if (hoverIdRef.current && ids.has(hoverIdRef.current)) hoverIdRef.current = null;
      requestDraw();
      return;
    }

    if (payload.type === "clear") {
      objectsRef.current = [];
      liveStrokesRef.current.clear();
      currentStrokeRef.current = null;
      setSelected(null);
      hoverIdRef.current = null;
      requestDraw();
    }
  };
  handlerRef.current = handleSocketMessage;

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
      sendPresence(true);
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
  }, [boardId, board?.share_token, sendPresence]);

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
      } else {
        sendPresence(true);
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
      try { wsRef.current?.close(); } catch {}
      wsRef.current = null;
      remotePresenceRef.current.clear();
      laserTrailsRef.current.clear();
    };
  }, [board?.id, board?.share_token, connectSocket, sendPresence]);

  // Резервная синхронизация, если WebSocket недоступен.
  useEffect(() => {
    if (!boardId) return;
    const sync = async () => {
      if (document.visibilityState === "hidden") return;
      if (wsRef.current?.readyState === WebSocket.OPEN) return;
      if (interactionRef.current) return;
      if (Date.now() - lastMutationRef.current < 1800) return;
      try {
        const res = await apiFetch(`/boards/${boardId}`);
        if (!res.ok) return;
        const data: Board = await res.json();
        const remote = normalizeObjects(data.data);
        const mergedMap = new Map<string, BoardObj>();
        for (const obj of remote) mergedMap.set(obj.id, obj);
        for (const obj of objectsRef.current) {
          if (unsavedRef.current.has(obj.id)) mergedMap.set(obj.id, obj);
        }
        const merged = Array.from(mergedMap.values());
        if (JSON.stringify(merged) === JSON.stringify(objectsRef.current)) return;
        if (interactionRef.current) return;
        objectsRef.current = merged;
        if (selectedIdRef.current && !merged.some((o) => o.id === selectedIdRef.current)) setSelected(null);
        if (hoverIdRef.current && !merged.some((o) => o.id === hoverIdRef.current)) hoverIdRef.current = null;
        requestDraw();
      } catch {}
    };
    const interval = setInterval(() => { void sync(); }, 3000);
    return () => clearInterval(interval);
  }, [boardId, requestDraw, setSelected]);

  const isReady = Boolean(board) && !loading && !error;

  // Размер canvas под область просмотра (с учётом Retina).
  useEffect(() => {
    if (!isReady) return;
    const viewport = viewportRef.current;
    const canvas = canvasRef.current;
    if (!viewport || !canvas) return;
    const update = () => {
      const w = Math.max(1, viewport.clientWidth);
      const h = Math.max(1, viewport.clientHeight);
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      viewRef.current = { w, h, dpr };
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      requestDraw();
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [isReady, requestDraw]);

  // Колесо/пинч на трекпаде — масштаб вокруг курсора.
  useEffect(() => {
    if (!isReady) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = viewport.getBoundingClientRect();
      const vx = event.clientX - rect.left - rect.width / 2;
      const vy = event.clientY - rect.top - rect.height / 2;
      const unit = event.deltaMode === 1 ? 24 : event.deltaMode === 2 ? rect.height : 1;
      const delta = event.deltaY * unit;
      if (!delta) return;
      const sensitivity = event.ctrlKey ? 0.01 : 0.0018;
      const factor = Math.min(2, Math.max(0.5, Math.exp(-delta * sensitivity)));
      const cam = camRef.current;
      const nextZoom = clampZoom(cam.zoom * factor);
      if (nextZoom === cam.zoom) return;
      const worldX = (vx - cam.panX) / cam.zoom;
      const worldY = (vy - cam.panY) / cam.zoom;
      camRef.current = {
        zoom: nextZoom,
        panX: vx - worldX * nextZoom,
        panY: vy - worldY * nextZoom,
      };
      setZoomUi(nextZoom);
      requestDraw();
    };
    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", onWheel);
  }, [isReady, requestDraw]);

  const zoomBy = (delta: number) => {
    const cam = camRef.current;
    const next = clampZoom(Math.round((cam.zoom + delta) * 100) / 100);
    if (next === cam.zoom) return;
    const ratio = next / cam.zoom;
    camRef.current = { zoom: next, panX: cam.panX * ratio, panY: cam.panY * ratio };
    setZoomUi(next);
    requestDraw();
  };

  const resetView = () => {
    camRef.current = { zoom: 1, panX: 0, panY: 0 };
    setZoomUi(1);
    requestDraw();
  };

  // Refs для обработчиков клавиатуры.
  const deleteObjectRef = useRef(deleteObject);
  deleteObjectRef.current = deleteObject;
  const cancelPendingImageRef = useRef(cancelPendingImage);
  cancelPendingImageRef.current = cancelPendingImage;

  // Пробел + перетаскивание, Delete, Escape, Ctrl+Z.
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
      if (isTyping(event.target) || textEditorOpenRef.current) return;
      if (event.code === "Space") {
        event.preventDefault();
        if (!spaceRef.current) {
          spaceRef.current = true;
          setSpaceHeld(true);
        }
        return;
      }
      if (event.key === "Delete" || event.key === "Backspace") {
        if (selectedIdRef.current) {
          event.preventDefault();
          deleteObjectRef.current(selectedIdRef.current);
        }
        return;
      }
      if (event.key === "Escape") {
        if (pendingImageRef.current) cancelPendingImageRef.current();
        setSelected(null);
        hoverIdRef.current = null;
        requestDraw();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        undoRef.current();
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
  }, [isReady, requestDraw, setSelected]);

  // ── Координаты и hit-testing ──
  const screenToWorld = (clientX: number, clientY: number): Point => {
    const viewport = viewportRef.current;
    if (!viewport) return { x: 0, y: 0 };
    const rect = viewport.getBoundingClientRect();
    const vx = clientX - rect.left - rect.width / 2;
    const vy = clientY - rect.top - rect.height / 2;
    const cam = camRef.current;
    return { x: (vx - cam.panX) / cam.zoom, y: (vy - cam.panY) / cam.zoom };
  };

  const clientToLocal = (clientX: number, clientY: number): Point => {
    const viewport = viewportRef.current;
    if (!viewport) return { x: 0, y: 0 };
    const rect = viewport.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  };

  const hitTest = (world: Point, eraser = false): BoardObj | null => {
    const zoom = camRef.current.zoom;
    for (let i = objectsRef.current.length - 1; i >= 0; i -= 1) {
      if (hitTestObject(objectsRef.current[i], world, zoom, eraser)) return objectsRef.current[i];
    }
    return null;
  };

  const hitHandle = (local: Point, obj: BoardObj): Handle | null => {
    const b = getBounds(obj);
    const zoom = camRef.current.zoom;
    const { panX, panY } = camRef.current;
    const view = viewRef.current;
    const margin = 5 / zoom;
    const corners: Array<{ h: Handle; p: Point }> = [
      { h: "nw", p: { x: b.x - margin, y: b.y - margin } },
      { h: "ne", p: { x: b.x + b.w + margin, y: b.y - margin } },
      { h: "sw", p: { x: b.x - margin, y: b.y + b.h + margin } },
      { h: "se", p: { x: b.x + b.w + margin, y: b.y + b.h + margin } },
    ];
    for (const corner of corners) {
      const sx = corner.p.x * zoom + panX + view.w / 2;
      const sy = corner.p.y * zoom + panY + view.h / 2;
      if (Math.hypot(local.x - sx, local.y - sy) <= 16) return corner.h;
    }
    return null;
  };

  // ── Текстовый редактор ──
  const openTextEditor = (state: TextEditorState) => {
    setTextEditor(state);
    textEditorOpenRef.current = true;
    sendPresence(true);
    setTimeout(() => {
      textAreaRef.current?.focus();
      textAreaRef.current?.select();
    }, 80);
  };

  const closeTextEditor = () => {
    setTextEditor(null);
    textEditorOpenRef.current = false;
    sendPresence(true);
  };

  const saveTextEditor = () => {
    if (!textEditor) return;
    const value = textEditor.value.replace(/\s+$/, "");
    lastMutationRef.current = Date.now();
    if (textEditor.id) {
      const index = objectsRef.current.findIndex((o) => o.id === textEditor.id);
      if (index === -1) { closeTextEditor(); return; }
      const before = clone(objectsRef.current[index]);
      const obj = objectsRef.current[index];
      if (!value.trim()) {
        if (obj.type === "text") {
          closeTextEditor();
          deleteObject(obj.id);
          return;
        }
        if (obj.type === "shape") {
          const updated: ShapeObj = { ...obj };
          delete updated.text;
          objectsRef.current[index] = updated;
          pushUndo({ kind: "update", before, after: clone(updated) });
          unsavedRef.current.add(updated.id);
          sendSocket({ type: "object", object: updated });
          scheduleSave();
        }
        closeTextEditor();
        requestDraw();
        return;
      }
      if (obj.type === "text") {
        const m = measureTextBlock(value, obj.fontSize);
        const updated: TextObj = { ...obj, text: value, w: m.w, h: m.h };
        objectsRef.current[index] = updated;
        pushUndo({ kind: "update", before, after: clone(updated) });
        unsavedRef.current.add(updated.id);
        sendSocket({ type: "object", object: updated });
        scheduleSave();
      } else if (obj.type === "shape") {
        const updated: ShapeObj = { ...obj, text: value };
        objectsRef.current[index] = updated;
        pushUndo({ kind: "update", before, after: clone(updated) });
        unsavedRef.current.add(updated.id);
        sendSocket({ type: "object", object: updated });
        scheduleSave();
      }
      closeTextEditor();
      requestDraw();
      return;
    }

    const text = value.replace(/^\n+/, "");
    if (!text.trim()) { closeTextEditor(); return; }
    const m = measureTextBlock(text, textEditor.fontSize);
    const obj: TextObj = {
      id: newId(),
      type: "text",
      x: textEditor.x,
      y: textEditor.y,
      w: m.w,
      h: m.h,
      text,
      color: textEditor.color,
      fontSize: textEditor.fontSize,
      owner: selfIdRef.current || undefined,
      ownerName: user?.username || user?.email || undefined,
    };
    objectsRef.current.push(obj);
    pushUndo({ kind: "add", ids: [obj.id] });
    unsavedRef.current.add(obj.id);
    sendSocket({ type: "object", object: obj });
    scheduleSave();
    textEditorOpenRef.current = false;
    setTextEditor(null);
    chooseTool("select");
    setSelected(obj.id);
    requestDraw();
    sendPresence(true);
  };

  // ── Вставка изображений ──
  const pickImageFile = async (file: File) => {
    if (!(file.type.startsWith("image/") || /\.svg$/i.test(file.name))) {
      showToast("Выберите изображение");
      return;
    }
    try {
      const { width, height, url } = await loadImageFileSize(file);
      if (pendingImageRef.current) URL.revokeObjectURL(pendingImageRef.current.url);
      const pending: PendingImage = { file, url, width, height, name: file.name || "image" };
      pendingImageRef.current = pending;
      setPendingImage(pending);
      toolRef.current = "image";
      setTool("image");
      setSelected(null);
      hoverIdRef.current = null;
      requestDraw();
      sendPresence(true);
    } catch {
      showToast("Не удалось открыть изображение");
    }
  };

  const uploadPendingImage = async (rect: Bounds) => {
    const pending = pendingImageRef.current;
    if (!pending) return;
    setUploadingImage(true);
    try {
      const form = new FormData();
      form.append("file", pending.file, pending.name || "image");
      const res = await apiFetch("/boards/upload", { method: "POST", body: form });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        showToast(data.detail || "Не удалось загрузить изображение");
        return;
      }
      const data = await res.json();
      const obj: ImageObj = {
        id: newId(),
        type: "image",
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: rect.h,
        src: data.url,
        name: pending.name,
        owner: selfIdRef.current || undefined,
        ownerName: user?.username || user?.email || undefined,
      };
      objectsRef.current.push(obj);
      pushUndo({ kind: "add", ids: [obj.id] });
      unsavedRef.current.add(obj.id);
      lastMutationRef.current = Date.now();
      sendSocket({ type: "object", object: obj });
      scheduleSave();
      cancelPendingImage();
      toolRef.current = "select";
      setTool("select");
      setSelected(obj.id);
      requestDraw();
      sendPresence(true);
    } catch {
      showToast("Нет связи с сервером");
    } finally {
      setUploadingImage(false);
    }
  };

  const onDrop = async (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    const file = Array.from(event.dataTransfer.files || []).find(
      (f) => f.type.startsWith("image/") || /\.svg$/i.test(f.name),
    );
    if (!file) return;
    try {
      const { width, height, url } = await loadImageFileSize(file);
      const maxSide = 360;
      const scale = Math.min(1, maxSide / Math.max(width, height, 1));
      const w = Math.max(48, width * scale);
      const h = Math.max(48, height * scale);
      const world = screenToWorld(event.clientX, event.clientY);
      if (pendingImageRef.current) URL.revokeObjectURL(pendingImageRef.current.url);
      const pending: PendingImage = { file, url, width, height, name: file.name || "image" };
      pendingImageRef.current = pending;
      setPendingImage(pending);
      await uploadPendingImage({ x: world.x - w / 2, y: world.y - h / 2, w, h });
    } catch {
      showToast("Не удалось вставить изображение");
    }
  };

  const cancelInteraction = () => {
    const inter = interactionRef.current;
    interactionRef.current = null;
    if (inter?.kind === "stroke") {
      currentStrokeRef.current = null;
      sendSocket({ type: "stroke_cancel", id: inter.stroke.id });
    } else if (inter?.kind === "move" || inter?.kind === "resize") {
      const index = objectsRef.current.findIndex((o) => o.id === inter.original.id);
      if (index !== -1) objectsRef.current[index] = clone(inter.original);
    }
    requestDraw();
    sendPresence(true);
  };

  // ── Pointer-события ──
  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!board) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    if (textEditorOpenRef.current) return;

    if (event.pointerType === "touch") {
      pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointersRef.current.size >= 2) {
        event.preventDefault();
        try { viewport.setPointerCapture(event.pointerId); } catch {}
        if (!pinchRef.current) {
          if (interactionRef.current) cancelInteraction();
          if (panDragRef.current) {
            panDragRef.current = null;
            setIsPanning(false);
          }
          const pts = Array.from(pointersRef.current.values()).slice(0, 2);
          const rect = viewport.getBoundingClientRect();
          const mid = {
            x: (pts[0].x + pts[1].x) / 2 - rect.left - rect.width / 2,
            y: (pts[0].y + pts[1].y) / 2 - rect.top - rect.height / 2,
          };
          pinchRef.current = {
            startDist: Math.max(1, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)),
            startZoom: camRef.current.zoom,
            startPan: { x: camRef.current.panX, y: camRef.current.panY },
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

    const wantsPan = toolRef.current === "hand" || spaceRef.current || event.button === 1;
    if (wantsPan) {
      event.preventDefault();
      try { viewport.setPointerCapture(event.pointerId); } catch {}
      panDragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startPan: { x: camRef.current.panX, y: camRef.current.panY },
      };
      setIsPanning(true);
      return;
    }
    if (event.pointerType === "mouse" && event.button !== 0) return;

    const world = screenToWorld(event.clientX, event.clientY);
    const local = clientToLocal(event.clientX, event.clientY);
    pointerWorldRef.current = world;
    lastScreenRef.current = local;
    try { viewport.setPointerCapture(event.pointerId); } catch {}

    const toolNow = toolRef.current;
    const ownerName = user?.username || user?.email || undefined;
    const ownerId = selfIdRef.current || undefined;

    if (toolNow === "pen" || toolNow === "highlighter") {
      const thickness = toolNow === "highlighter" ? Math.max(16, sizeRef.current * 3.5) : sizeRef.current;
      const stroke: StrokeObj = {
        id: newId(),
        type: toolNow === "highlighter" ? "highlighter" : "stroke",
        color: colorRef.current,
        size: thickness,
        points: [world],
        owner: ownerId,
        ownerName,
      };
      currentStrokeRef.current = stroke;
      interactionRef.current = { kind: "stroke", pointerId: event.pointerId, stroke, sentCount: 1, lastSent: performance.now() };
      sendSocket({
        type: "stroke_live",
        stroke: { id: stroke.id, type: stroke.type, color: stroke.color, size: stroke.size, points: [world] },
      });
      sendPresence(true);
      requestDraw();
      return;
    }

    if (toolNow === "shape") {
      const kind = shapeKindRef.current;
      let shapeFill = fillRef.current;
      if (kind === "note" && shapeFill === "transparent") shapeFill = "#fde68a";
      if (kind === "bubble" && shapeFill === "transparent") shapeFill = "#ffffff";
      const draft: ShapeObj = {
        id: newId(),
        type: "shape",
        shape: kind,
        x: world.x,
        y: world.y,
        w: 0,
        h: 0,
        color: colorRef.current,
        fill: shapeFill,
        strokeWidth: Math.max(2, Math.round(sizeRef.current / 2)),
        owner: ownerId,
        ownerName,
      };
      interactionRef.current = { kind: "shape", pointerId: event.pointerId, start: world, draft };
      sendPresence(true);
      requestDraw();
      return;
    }

    if (toolNow === "image") {
      if (!pendingImageRef.current) {
        imageInputRef.current?.click();
        try { viewport.releasePointerCapture(event.pointerId); } catch {}
        return;
      }
      interactionRef.current = { kind: "image", pointerId: event.pointerId, start: world, rect: { x: world.x, y: world.y, w: 0, h: 0 } };
      sendPresence(true);
      requestDraw();
      return;
    }

    if (toolNow === "text") {
      try { viewport.releasePointerCapture(event.pointerId); } catch {}
      openTextEditor({ x: world.x, y: world.y, value: "", color: colorRef.current, fontSize: 24, title: "Новый текст" });
      return;
    }

    if (toolNow === "laser") {
      interactionRef.current = { kind: "laser", pointerId: event.pointerId };
      const t = performance.now();
      laserTrailsRef.current.set("self", { points: [{ x: world.x, y: world.y, t }], color: "#ef4444" });
      laserSendBufRef.current = { points: [{ x: world.x, y: world.y }], last: t };
      sendSocket({ type: "laser", points: [{ x: world.x, y: world.y }] });
      sendPresence(true);
      requestDraw();
      return;
    }

    if (toolNow === "eraser") {
      interactionRef.current = { kind: "erase", pointerId: event.pointerId };
      const hit = hitTest(world, true);
      if (hit) deleteObject(hit.id);
      sendPresence(true);
      requestDraw();
      return;
    }

    if (toolNow === "select") {
      const selId = selectedIdRef.current;
      if (selId) {
        const sel = objectsRef.current.find((o) => o.id === selId);
        if (sel) {
          const handle = hitHandle(local, sel);
          if (handle) {
            interactionRef.current = {
              kind: "resize",
              pointerId: event.pointerId,
              id: sel.id,
              handle,
              original: clone(sel),
              bounds: getBounds(sel),
              changed: false,
            };
            sendPresence(true);
            return;
          }
        }
      }
      const hit = hitTest(world, false);
      if (hit) {
        setSelected(hit.id);
        interactionRef.current = {
          kind: "move",
          pointerId: event.pointerId,
          id: hit.id,
          startWorld: world,
          original: clone(hit),
          changed: false,
        };
      } else {
        setSelected(null);
        interactionRef.current = null;
        try { viewport.releasePointerCapture(event.pointerId); } catch {}
      }
      sendPresence(true);
      requestDraw();
    }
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
        const viewport = viewportRef.current;
        if (!viewport) return;
        const rect = viewport.getBoundingClientRect();
        const dist = Math.max(1, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y));
        const mid = {
          x: (pts[0].x + pts[1].x) / 2 - rect.left - rect.width / 2,
          y: (pts[0].y + pts[1].y) / 2 - rect.top - rect.height / 2,
        };
        const nextZoom = clampZoom(pinch.startZoom * (dist / pinch.startDist));
        const worldX = (pinch.startMid.x - pinch.startPan.x) / pinch.startZoom;
        const worldY = (pinch.startMid.y - pinch.startPan.y) / pinch.startZoom;
        camRef.current = {
          zoom: nextZoom,
          panX: mid.x - worldX * nextZoom,
          panY: mid.y - worldY * nextZoom,
        };
        setZoomUi(nextZoom);
        requestDraw();
        return;
      }
      if (multiTouchRef.current) return;
    }

    const panDrag = panDragRef.current;
    if (panDrag && panDrag.pointerId === event.pointerId) {
      event.preventDefault();
      camRef.current = {
        ...camRef.current,
        panX: panDrag.startPan.x + (event.clientX - panDrag.startX),
        panY: panDrag.startPan.y + (event.clientY - panDrag.startY),
      };
      requestDraw();
      return;
    }

    const world = screenToWorld(event.clientX, event.clientY);
    const local = clientToLocal(event.clientX, event.clientY);
    pointerWorldRef.current = world;
    lastScreenRef.current = local;
    const inter = interactionRef.current;

    if (inter?.kind === "stroke") {
      if (inter.pointerId !== event.pointerId) return;
      event.preventDefault();
      const native = event.nativeEvent as PointerEvent & { getCoalescedEvents?: () => PointerEvent[] };
      let samples: Array<{ clientX: number; clientY: number }> = [event];
      if (typeof native.getCoalescedEvents === "function") {
        const coalesced = native.getCoalescedEvents();
        if (coalesced && coalesced.length) samples = coalesced;
      }
      const stroke = inter.stroke;
      for (const sample of samples) {
        const p = screenToWorld(sample.clientX, sample.clientY);
        const prev = stroke.points[stroke.points.length - 1];
        if (prev && Math.abs(prev.x - p.x) < 0.01 && Math.abs(prev.y - p.y) < 0.01) continue;
        stroke.points.push(p);
      }
      const now = performance.now();
      if (now - inter.lastSent >= 20 && stroke.points.length > inter.sentCount) {
        sendSocket({
          type: "stroke_live",
          stroke: {
            id: stroke.id,
            type: stroke.type,
            color: stroke.color,
            size: stroke.size,
            points: stroke.points.slice(inter.sentCount),
          },
        });
        inter.sentCount = stroke.points.length;
        inter.lastSent = now;
      }
      requestDraw();
      sendPresence(false);
      return;
    }

    if (inter?.kind === "shape") {
      if (inter.pointerId !== event.pointerId) return;
      const rect = normalizeRect(inter.start, world, event.shiftKey);
      inter.draft.x = rect.x;
      inter.draft.y = rect.y;
      inter.draft.w = rect.w;
      inter.draft.h = rect.h;
      requestDraw();
      sendPresence(false);
      return;
    }

    if (inter?.kind === "image") {
      if (inter.pointerId !== event.pointerId) return;
      inter.rect = normalizeRect(inter.start, world, event.shiftKey);
      requestDraw();
      sendPresence(false);
      return;
    }

    if (inter?.kind === "move") {
      if (inter.pointerId !== event.pointerId) return;
      const dx = world.x - inter.startWorld.x;
      const dy = world.y - inter.startWorld.y;
      if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) inter.changed = true;
      const moved = translateObject(inter.original, dx, dy);
      const index = objectsRef.current.findIndex((o) => o.id === inter.id);
      if (index !== -1) objectsRef.current[index] = moved;
      requestDraw();
      sendPresence(false);
      return;
    }

    if (inter?.kind === "resize") {
      if (inter.pointerId !== event.pointerId) return;
      const minSize = Math.max(6, 10 / camRef.current.zoom);
      const nextBounds = resizedBounds(inter.bounds, inter.handle, world, minSize);
      inter.changed = true;
      const updated = transformObject(inter.original, inter.bounds, nextBounds);
      const index = objectsRef.current.findIndex((o) => o.id === inter.id);
      if (index !== -1) objectsRef.current[index] = updated;
      requestDraw();
      sendPresence(false);
      return;
    }

    if (inter?.kind === "erase") {
      if (inter.pointerId !== event.pointerId) return;
      const hit = hitTest(world, true);
      if (hit) deleteObject(hit.id);
      requestDraw();
      sendPresence(false);
      return;
    }

    if (inter?.kind === "laser") {
      if (inter.pointerId !== event.pointerId) return;
      event.preventDefault();
      const now = performance.now();
      let trail = laserTrailsRef.current.get("self");
      if (!trail) {
        trail = { points: [], color: "#ef4444" };
        laserTrailsRef.current.set("self", trail);
      }
      const last = trail.points[trail.points.length - 1];
      if (!last || Math.hypot(world.x - last.x, world.y - last.y) > 1 / camRef.current.zoom) {
        trail.points.push({ x: world.x, y: world.y, t: now });
        laserSendBufRef.current.points.push({ x: world.x, y: world.y });
      }
      if (now - laserSendBufRef.current.last >= 30 && laserSendBufRef.current.points.length) {
        sendSocket({ type: "laser", points: laserSendBufRef.current.points });
        laserSendBufRef.current = { points: [], last: now };
      }
      requestDraw();
      sendPresence(false);
      return;
    }

    if (toolRef.current === "eraser") {
      const hit = hitTest(world, true);
      hoverIdRef.current = hit?.id || null;
      requestDraw();
    } else if (hoverIdRef.current) {
      hoverIdRef.current = null;
      requestDraw();
    }
    sendPresence(false);
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const viewport = viewportRef.current;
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
      try { viewport?.releasePointerCapture(event.pointerId); } catch {}
      return;
    }

    const inter = interactionRef.current;
    if (!inter || inter.pointerId !== event.pointerId) {
      try { viewport?.releasePointerCapture(event.pointerId); } catch {}
      return;
    }
    if (event.type === "pointercancel") {
      cancelInteraction();
      try { viewport?.releasePointerCapture(event.pointerId); } catch {}
      return;
    }

    interactionRef.current = null;
    try { viewport?.releasePointerCapture(event.pointerId); } catch {}
    lastMutationRef.current = Date.now();

    if (inter.kind === "stroke") {
      currentStrokeRef.current = null;
      const stroke = inter.stroke;
      objectsRef.current.push(stroke);
      unsavedRef.current.add(stroke.id);
      pushUndo({ kind: "add", ids: [stroke.id] });
      sendSocket({ type: "object", object: stroke });
      scheduleSave();
      requestDraw();
    } else if (inter.kind === "shape") {
      const draft = inter.draft;
      if (draft.w < 6 || draft.h < 6) {
        const dw = draft.shape === "note" ? 170 : draft.shape === "bubble" ? 190 : 120;
        const dh = draft.shape === "note" ? 120 : draft.shape === "bubble" ? 105 : 90;
        draft.x = inter.start.x - dw / 2;
        draft.y = inter.start.y - dh / 2;
        draft.w = dw;
        draft.h = dh;
      }
      objectsRef.current.push(draft);
      unsavedRef.current.add(draft.id);
      pushUndo({ kind: "add", ids: [draft.id] });
      sendSocket({ type: "object", object: draft });
      scheduleSave();
      requestDraw();
      if (draft.shape === "note" || draft.shape === "bubble") {
        openTextEditor({
          id: draft.id,
          x: draft.x,
          y: draft.y,
          value: "",
          color: draft.color,
          fontSize: 18,
          title: draft.shape === "note" ? "Текст заметки" : "Текст в облачке",
        });
      }
    } else if (inter.kind === "image") {
      const pending = pendingImageRef.current;
      if (pending) {
        let rect = inter.rect;
        if (rect.w < 8 || rect.h < 8) {
          const maxSide = 340;
          const scale = Math.min(1, maxSide / Math.max(pending.width, pending.height, 1));
          const w = Math.max(80, pending.width * scale);
          const h = Math.max(60, pending.height * scale);
          rect = { x: inter.start.x, y: inter.start.y, w, h };
        }
        void uploadPendingImage(rect);
      } else {
        requestDraw();
      }
    } else if (inter.kind === "move" || inter.kind === "resize") {
      if (inter.changed) {
        const updated = objectsRef.current.find((o) => o.id === inter.id);
        if (updated) {
          pushUndo({ kind: "update", before: inter.original, after: clone(updated) });
          unsavedRef.current.add(updated.id);
          sendSocket({ type: "object", object: updated });
          scheduleSave();
        }
      }
      requestDraw();
    } else if (inter.kind === "laser") {
      if (laserSendBufRef.current.points.length) {
        sendSocket({ type: "laser", points: laserSendBufRef.current.points });
        laserSendBufRef.current = { points: [], last: performance.now() };
      }
      requestDraw();
    } else {
      requestDraw();
    }
    sendPresence(true);
  };

  const onPointerLeave = () => {
    hoverIdRef.current = null;
    lastScreenRef.current = null;
    pointerWorldRef.current = null;
    requestDraw();
    sendPresence(true);
  };

  const onDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (toolRef.current !== "select" || textEditorOpenRef.current) return;
    const world = screenToWorld(event.clientX, event.clientY);
    const hit = hitTest(world, false);
    if (!hit) return;
    if (hit.type === "text") {
      setSelected(hit.id);
      openTextEditor({
        id: hit.id,
        x: hit.x,
        y: hit.y,
        value: hit.text,
        color: hit.color,
        fontSize: hit.fontSize,
        title: "Редактировать текст",
      });
    } else if (hit.type === "shape") {
      setSelected(hit.id);
      openTextEditor({
        id: hit.id,
        x: hit.x,
        y: hit.y,
        value: hit.text || "",
        color: hit.color,
        fontSize: 18,
        title: hit.shape === "note" ? "Текст заметки" : hit.shape === "bubble" ? "Текст в облачке" : "Текст фигуры",
      });
    }
  };

  const clearBoardConfirmed = () => {
    setConfirmClear(false);
    if (!objectsRef.current.length) return;
    const before = objectsRef.current.map((o) => clone(o));
    objectsRef.current = [];
    liveStrokesRef.current.clear();
    currentStrokeRef.current = null;
    setSelected(null);
    hoverIdRef.current = null;
    unsavedRef.current.clear();
    pushUndo({ kind: "clear", objects: before });
    lastMutationRef.current = Date.now();
    sendSocket({ type: "clear" });
    scheduleSave();
    requestDraw();
    sendPresence(true);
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

  const selectColor = (value: string) => {
    setColor(value);
    colorRef.current = value;
    const current = toolRef.current;
    if (current === "hand" || current === "eraser" || current === "laser" || current === "select") {
      chooseTool(current === "hand" || current === "select" ? "pen" : current === "eraser" ? "pen" : "laser");
      setColor(value);
      colorRef.current = value;
    } else {
      sendPresence(true);
      requestDraw();
    }
  };

  const selectSize = (value: number) => {
    setSize(value);
    sizeRef.current = value;
    if (toolRef.current !== "pen" && toolRef.current !== "highlighter" && toolRef.current !== "shape" && toolRef.current !== "text") {
      chooseTool("pen");
    } else {
      requestDraw();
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

  const panMode = tool === "hand" || spaceHeld;
  const cursorClass = isPanning ? "cursor-grabbing" : panMode ? "cursor-grab" : tool === "select" ? "cursor-default" : tool === "text" ? "cursor-text" : tool === "eraser" ? "cursor-none" : tool === "laser" ? "cursor-crosshair" : "cursor-crosshair";
  const toolBtn = (active: boolean) =>
    `flex items-center gap-1.5 px-2.5 md:px-3 py-2 rounded-xl text-sm border shrink-0 transition-colors ${active ? "bg-blue-600 text-white border-blue-600 shadow-sm" : "bg-white text-gray-600 border-gray-200 hover:bg-gray-50"}`;

  return (
    <main className="min-h-screen bg-gray-100">
      {toast && (
        <div className="fixed top-4 right-4 z-[300] bg-gray-900 text-white px-4 py-2 rounded-xl shadow-lg text-sm max-w-[80vw] truncate">
          {toast}
        </div>
      )}

      <div className="max-w-[1400px] mx-auto p-2 md:p-4">
        <div className="flex flex-wrap items-center gap-2 md:gap-3 mb-2 md:mb-3">
          <Link href="/boards" className="p-2 bg-white border rounded-xl hover:bg-gray-50 shrink-0" title="К доскам">
            <ArrowLeft size={18} />
          </Link>
          <div className="min-w-0 flex-1">
            <h1 className="text-base md:text-xl font-bold text-gray-800 truncate">{board.title}</h1>
            <div className="text-xs text-gray-500 flex items-center gap-2 flex-wrap">
              <button onClick={copyCode} className="font-mono bg-white border px-1.5 py-0.5 rounded hover:bg-gray-50" title="Скопировать код">
                {board.code}
              </button>
              <span className="hidden sm:flex items-center gap-1">
                <Users size={12} /> {board.is_owner ? "ваша доска" : "совместный доступ"}
              </span>
              {online.length > 0 && (
                <span className="flex items-center gap-1.5 min-w-0">
                  <span className="flex -space-x-1.5">
                    {online.slice(0, 4).map((o) => (
                      <span
                        key={o.user_id}
                        className="w-5 h-5 rounded-full text-white text-[9px] font-bold flex items-center justify-center ring-2 ring-white"
                        style={{ background: colorForUser(o.user_id) }}
                        title={o.name}
                      >
                        {o.name.slice(0, 1).toUpperCase()}
                      </span>
                    ))}
                  </span>
                  <span className="truncate max-w-[40vw] sm:max-w-[220px]">
                    {online.length > 4 ? `${online.length} онлайн` : online.map((o) => o.name).join(", ")}
                  </span>
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 md:gap-2 ml-auto">
            <div className="flex items-center gap-0.5 bg-white border rounded-xl px-1 py-1" title="Масштаб: колесо мыши, пинч на трекпаде или два пальца на телефоне">
              <button onClick={() => zoomBy(-0.25)} disabled={zoomUi <= MIN_ZOOM + 0.001} className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-600 disabled:opacity-30" title="Уменьшить">
                <ZoomOut size={16} />
              </button>
              <button onClick={resetView} className="px-1 text-xs font-medium text-gray-700 min-w-[44px]" title="Сбросить масштаб и положение">
                {Math.round(zoomUi * 100)}%
              </button>
              <button onClick={() => zoomBy(0.25)} disabled={zoomUi >= MAX_ZOOM - 0.001} className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-600 disabled:opacity-30" title="Увеличить">
                <ZoomIn size={16} />
              </button>
            </div>
            <button onClick={copyShareLink} className="flex items-center gap-1.5 bg-white border px-2.5 md:px-3 py-2 rounded-xl text-sm text-gray-700 hover:bg-gray-50" title="Скопировать ссылку">
              <Copy size={15} /> <span className="hidden sm:inline">Ссылка</span>
            </button>
            <button onClick={() => void saveBoard()} disabled={saving} className="flex items-center gap-1.5 bg-blue-600 text-white px-2.5 md:px-3 py-2 rounded-xl text-sm font-medium disabled:opacity-50" title="Сохранить">
              {saving ? <Loader2 size={15} className="animate-spin" /> : saved ? <Check size={15} /> : <Save size={15} />}
              <span className="hidden sm:inline">{saving ? "Сохраняем" : saved ? "Сохранено" : "Сохранить"}</span>
            </button>
          </div>
        </div>

        <div className="bg-white rounded-2xl border shadow-sm p-2 md:p-3">
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*,.svg"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0] || null;
              event.target.value = "";
              if (file) void pickImageFile(file);
            }}
          />

          {/* Панель инструментов */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1.5 mb-1.5">
            <button onClick={() => chooseTool("select")} className={toolBtn(tool === "select")} title="Выделитель: выбрать объект, двигать, менять размер">
              <MousePointer2 size={16} /> <span className="hidden sm:inline">Выделить</span>
            </button>
            <button onClick={() => chooseTool("pen")} className={toolBtn(tool === "pen")} title="Кисть">
              <Pencil size={16} /> <span className="hidden sm:inline">Кисть</span>
            </button>
            <button onClick={() => chooseTool("highlighter")} className={toolBtn(tool === "highlighter")} title="Выделитель-маркер: полупрозрачная линия поверх">
              <Highlighter size={16} /> <span className="hidden sm:inline">Маркер</span>
            </button>
            <button onClick={() => chooseTool("shape")} className={toolBtn(tool === "shape")} title="Фигуры">
              <Shapes size={16} /> <span className="hidden sm:inline">Фигуры</span>
            </button>
            <button
              onClick={() => imageInputRef.current?.click()}
              className={toolBtn(tool === "image")}
              title="Вставить изображение или фигуру из файла: выберите файл и растяните на доске"
            >
              <ImagePlus size={16} /> <span className="hidden sm:inline">Картинка</span>
            </button>
            <button onClick={() => chooseTool("text")} className={toolBtn(tool === "text")} title="Текст">
              <Type size={16} /> <span className="hidden sm:inline">Текст</span>
            </button>
            <button onClick={() => chooseTool("eraser")} className={toolBtn(tool === "eraser")} title="Объектный ластик: удаляет объекты, на которые наводишь">
              <Eraser size={16} /> <span className="hidden sm:inline">Ластик</span>
            </button>
            <button onClick={() => chooseTool("laser")} className={toolBtn(tool === "laser")} title="Лазер: красная исчезающая полоса за курсором">
              <Zap size={16} /> <span className="hidden sm:inline">Лазер</span>
            </button>
            <button onClick={() => chooseTool(tool === "hand" ? "select" : "hand")} className={toolBtn(tool === "hand")} title="Рука: двигать холст (также пробел + перетаскивание или средняя кнопка мыши)">
              <Hand size={16} /> <span className="hidden sm:inline">Рука</span>
            </button>

            <div className="ml-auto flex items-center gap-1.5 pl-2 shrink-0">
              <button onClick={undo} disabled={!canUndo} className="flex items-center gap-1.5 px-2.5 md:px-3 py-2 rounded-xl border bg-white text-sm text-gray-700 disabled:opacity-40 hover:bg-gray-50" title="Отменить (Ctrl+Z)">
                <Undo2 size={16} /> <span className="hidden md:inline">Отменить</span>
              </button>
              <button onClick={() => setConfirmClear(true)} disabled={!canUndo} className="flex items-center gap-1.5 px-2.5 md:px-3 py-2 rounded-xl border bg-white text-sm text-red-600 disabled:opacity-40 hover:bg-red-50" title="Очистить доску">
                <Trash2 size={16} /> <span className="hidden md:inline">Очистить</span>
              </button>
            </div>
          </div>

          {/* Контекстные настройки инструмента */}
          <div className="flex flex-wrap items-center gap-2 mb-2">
            {(tool === "pen" || tool === "highlighter" || tool === "shape" || tool === "text") && (
              <div className="flex items-center gap-1.5">
                {COLORS.map((value) => (
                  <button
                    key={value}
                    onClick={() => selectColor(value)}
                    className={`w-7 h-7 rounded-full border-2 shrink-0 transition-transform active:scale-90 ${color === value ? "ring-2 ring-blue-400 ring-offset-1" : ""}`}
                    style={{ background: value, borderColor: value === "#ffffff" ? "#d1d5db" : value }}
                    title={value}
                  />
                ))}
              </div>
            )}

            {(tool === "pen" || tool === "highlighter" || tool === "shape") && (
              <div className="flex items-center gap-1.5">
                {SIZES.map((value) => (
                  <button
                    key={value}
                    onClick={() => selectSize(value)}
                    className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 ${size === value ? "bg-gray-900 border-gray-900" : "bg-white border-gray-200"}`}
                    title={`Толщина ${value}`}
                  >
                    <span className={`rounded-full ${size === value ? "bg-white" : "bg-gray-700"}`} style={{ width: Math.min(value, 14), height: Math.min(value, 14) }} />
                  </button>
                ))}
              </div>
            )}

            {tool === "shape" && (
              <div className="flex items-center gap-1.5 overflow-x-auto max-w-full pb-0.5">
                {SHAPE_KINDS.map((item) => (
                  <button
                    key={item.kind}
                    onClick={() => {
                      setShapeKind(item.kind);
                      shapeKindRef.current = item.kind;
                      if (toolRef.current !== "shape") chooseTool("shape");
                    }}
                    className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${shapeKind === item.kind ? "bg-blue-50 border-blue-500 text-blue-600" : "bg-white border-gray-200 text-gray-600 hover:bg-gray-50"}`}
                    title={item.label}
                  >
                    <ShapePreview kind={item.kind} />
                  </button>
                ))}
                <div className="w-px h-7 bg-gray-200 mx-1 shrink-0" />
                {FILLS.map((value) => (
                  <button
                    key={value}
                    onClick={() => {
                      setFill(value);
                      fillRef.current = value;
                      if (toolRef.current !== "shape") chooseTool("shape");
                      requestDraw();
                    }}
                    className={`w-7 h-7 rounded-lg border shrink-0 relative overflow-hidden ${fill === value ? "ring-2 ring-blue-400 ring-offset-1" : ""}`}
                    style={{ background: value === "transparent" ? "#ffffff" : value, borderColor: "#d1d5db" }}
                    title={value === "transparent" ? "Без заливки" : `Заливка ${value}`}
                  >
                    {value === "transparent" && <span className="absolute inset-0 block" style={{ background: "linear-gradient(135deg, transparent 45%, #ef4444 46%, #ef4444 54%, transparent 55%)" }} />}
                  </button>
                ))}
              </div>
            )}

            {tool === "select" && (
              <div className="flex items-center gap-2 flex-wrap text-xs text-gray-500">
                <span className="bg-gray-50 border rounded-lg px-2.5 py-1.5">
                  Нажмите на объект, чтобы выбрать. Тяните за уголки — размер, тяните объект — перемещение. Двойной клик — текст.
                </span>
                {selectedId && (
                  <button
                    onClick={() => deleteObject(selectedId)}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-red-200 bg-red-50 text-red-600 text-sm font-medium hover:bg-red-100"
                  >
                    <Trash2 size={14} /> Удалить выбранное
                  </button>
                )}
              </div>
            )}

            {tool === "image" && (
              <div className="flex items-center gap-2 flex-wrap text-xs text-gray-500">
                <span className="bg-blue-50 border border-blue-100 text-blue-700 rounded-lg px-2.5 py-1.5">
                  {pendingImage ? "Потяните по доске от начала до нужного размера — изображение встанет в этот прямоугольник." : "Выберите файл изображения."}
                </span>
                <button onClick={() => imageInputRef.current?.click()} className="px-3 py-1.5 rounded-xl border bg-white text-gray-700 text-sm hover:bg-gray-50">
                  {pendingImage ? "Другой файл" : "Выбрать файл"}
                </button>
                {pendingImage && (
                  <button onClick={() => { cancelPendingImage(); chooseTool("select"); }} className="px-3 py-1.5 rounded-xl border bg-white text-gray-700 text-sm hover:bg-gray-50">
                    Отмена
                  </button>
                )}
              </div>
            )}

            {tool === "eraser" && (
              <span className="text-xs text-gray-500 bg-gray-50 border rounded-lg px-2.5 py-1.5">
                Объектный ластик: наведите или проведите по объектам — они удалятся (не стирает область под курсором).
              </span>
            )}

            {tool === "laser" && (
              <span className="text-xs text-gray-500 bg-gray-50 border rounded-lg px-2.5 py-1.5">
                Лазер: красная исчезающая полоса за курсором, видна всем участникам.
              </span>
            )}

            {tool === "text" && (
              <span className="text-xs text-gray-500 bg-gray-50 border rounded-lg px-2.5 py-1.5">
                Нажмите на доску в нужном месте и введите текст.
              </span>
            )}

            {tool === "hand" && (
              <span className="text-xs text-gray-500 bg-gray-50 border rounded-lg px-2.5 py-1.5">
                Рука: перетаскивайте холст. Масштаб — колесо мыши или два пальца.
              </span>
            )}
          </div>

          {/* Бесконечный холст */}
          <div
            ref={viewportRef}
            className={`relative w-full h-[68dvh] min-h-[380px] md:h-[72vh] overflow-hidden rounded-xl border border-gray-200 bg-white touch-none select-none ${cursorClass}`}
            style={{ touchAction: "none" }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onPointerLeave={onPointerLeave}
            onDoubleClick={onDoubleClick}
            onContextMenu={(event) => event.preventDefault()}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => { void onDrop(event); }}
          >
            <canvas ref={canvasRef} className="absolute inset-0 w-full h-full block" />

            {pendingImage && (
              <div
                className="absolute top-2 left-1/2 -translate-x-1/2 z-10 flex items-center gap-2 bg-gray-900/90 text-white text-xs px-3 py-2 rounded-full shadow-lg max-w-[94%]"
                onPointerDown={(event) => event.stopPropagation()}
              >
                <ImagePlus size={14} className="shrink-0" />
                <span className="truncate">Потяните по доске, чтобы разместить «{pendingImage.name}»</span>
                <button
                  onClick={() => { cancelPendingImage(); chooseTool("select"); }}
                  className="ml-1 p-0.5 rounded-full hover:bg-white/20 shrink-0"
                  title="Отмена"
                >
                  <X size={13} />
                </button>
              </div>
            )}

            {uploadingImage && (
              <div className="absolute inset-0 z-10 bg-white/50 flex items-center justify-center text-gray-700 text-sm gap-2 pointer-events-none">
                <Loader2 className="animate-spin" size={18} /> Загружаем изображение…
              </div>
            )}

            <div className="absolute bottom-2 left-2 right-2 hidden sm:flex justify-center pointer-events-none">
              <span className="text-[11px] text-gray-500 bg-white/85 backdrop-blur border border-gray-200 px-2.5 py-1 rounded-full">
                Бесконечный холст · Колесо/пинч — масштаб · Пробел + перетаскивание, «Рука» или средняя кнопка — двигать · Ctrl+Z — отменить
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Кастомное подтверждение очистки (без window.confirm) */}
      {confirmClear && (
        <div className="fixed inset-0 z-[130] bg-black/50 flex items-center justify-center p-4" onClick={() => setConfirmClear(false)}>
          <div className="bg-white rounded-2xl p-5 w-full max-w-sm shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <h3 className="font-bold text-gray-900 text-lg mb-1">Очистить доску?</h3>
            <p className="text-sm text-gray-500 mb-4">
              Все штрихи, фигуры, изображения и текст исчезнут у всех участников. Действие можно отменить кнопкой «Отменить» или Ctrl+Z.
            </p>
            <div className="flex justify-end gap-2">
              <button onClick={() => setConfirmClear(false)} className="px-4 py-2 rounded-xl border text-sm text-gray-700 hover:bg-gray-50">
                Отмена
              </button>
              <button onClick={clearBoardConfirmed} className="px-4 py-2 rounded-xl bg-red-600 text-white text-sm font-medium hover:bg-red-700">
                Очистить
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Редактор текста */}
      {textEditor && (
        <div className="fixed inset-0 z-[140] bg-black/50 flex items-center justify-center p-4" onClick={closeTextEditor}>
          <div className="bg-white rounded-2xl p-4 w-full max-w-md shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-center justify-between mb-2">
              <h3 className="font-bold text-gray-900">{textEditor.title}</h3>
              <button onClick={closeTextEditor} className="p-1 text-gray-500 hover:bg-gray-100 rounded-lg">
                <X size={18} />
              </button>
            </div>
            <textarea
              ref={textAreaRef}
              value={textEditor.value}
              onChange={(event) => setTextEditor({ ...textEditor, value: event.target.value })}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                  event.preventDefault();
                  saveTextEditor();
                }
              }}
              rows={4}
              placeholder="Введите текст…"
              className="w-full rounded-xl border border-gray-300 p-3 text-sm text-gray-900 outline-none focus:ring-2 focus:ring-blue-400 resize-none"
            />
            <div className="flex items-center justify-between mt-3 gap-2">
              <span className="text-[11px] text-gray-400 hidden sm:inline">Ctrl+Enter — сохранить</span>
              <div className="flex gap-2 ml-auto">
                <button onClick={closeTextEditor} className="px-4 py-2 rounded-xl border text-sm text-gray-700 hover:bg-gray-50">
                  Отмена
                </button>
                <button onClick={saveTextEditor} className="px-4 py-2 rounded-xl bg-blue-600 text-white text-sm font-medium hover:bg-blue-700">
                  Сохранить
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
