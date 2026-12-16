"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Copy, LayoutGrid, Plus, Trash2, X } from "lucide-react";
import { apiFetch } from "../lib/api";

type Board = {
  id: string;
  title: string;
  code: string;
  share_token: string;
  role: string;
  is_owner: boolean;
  updated_at?: string | null;
};

export default function BoardsPage() {
  const router = useRouter();
  const [boards, setBoards] = useState<Board[]>([]);
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<Board | null>(null);
  const [deleting, setDeleting] = useState(false);

  const showToast = (text: string) => {
    setToast(text);
    setTimeout(() => setToast(""), 3000);
  };

  const loadBoards = async () => {
    const res = await apiFetch("/boards");
    if (res.ok) setBoards(await res.json());
    setLoading(false);
  };

  useEffect(() => {
    loadBoards();
  }, []);

  const createBoard = async () => {
    const res = await apiFetch("/boards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: title.trim() || "Новая доска" }),
    });
    if (res.ok) {
      const board: Board = await res.json();
      setCreateOpen(false);
      setTitle("");
      router.push(`/boards/${board.id}`);
    } else {
      const data = await res.json().catch(() => ({}));
      setError(data.detail || "Не удалось создать доску");
    }
  };

  const joinBoard = async () => {
    if (!code.trim()) return;
    const res = await apiFetch("/boards/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: code.trim().toUpperCase() }),
    });
    if (res.ok) {
      const board: Board = await res.json();
      router.push(`/boards/${board.id}`);
    } else {
      const data = await res.json().catch(() => ({}));
      setError(data.detail || "Доска не найдена");
    }
  };

  const deleteBoard = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    const res = await apiFetch(`/boards/${deleteTarget.id}`, { method: "DELETE" });
    setDeleting(false);
    setDeleteTarget(null);
    if (res.ok) {
      showToast("Доска удалена");
      loadBoards();
    } else {
      const data = await res.json().catch(() => ({}));
      showToast(data.detail || "Не удалось удалить доску");
    }
  };

  const copyLink = async (board: Board) => {
    const link = `${window.location.origin}/boards/${board.id}?token=${board.share_token}`;
    try {
      await navigator.clipboard.writeText(link);
      showToast("Ссылка скопирована");
    } catch {
      showToast(link);
    }
  };

  return (
    <main className="min-h-screen bg-gray-50">
      {toast && <div className="fixed top-4 right-4 z-[100] bg-gray-900 text-white px-4 py-2 rounded-xl shadow-lg text-sm max-w-xs truncate">{toast}</div>}

      <div className="max-w-5xl mx-auto p-4 md:p-6 mt-2">
        <div className="flex items-center gap-3 mb-6">
          <Link href="/" className="p-2 bg-white border rounded-xl hover:bg-gray-50"><ArrowLeft size={20} /></Link>
          <h1 className="text-xl md:text-2xl font-bold text-gray-800 flex items-center gap-2">
            <LayoutGrid size={24} className="text-blue-600" /> Доски
          </h1>
          <div className="ml-auto flex gap-2">
            <button onClick={() => { setCreateOpen(true); setError(""); }} className="flex items-center gap-2 bg-black text-white px-4 py-2 rounded-xl hover:bg-gray-800 text-sm font-medium">
              <Plus size={17} /> Создать
            </button>
          </div>
        </div>

        <div className="bg-white border rounded-2xl p-4 mb-6 shadow-sm">
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              value={code}
              onChange={(event) => setCode(event.target.value.toUpperCase())}
              placeholder="Код доски (например A1B2C3)"
              className="flex-1 border rounded-xl px-4 py-2.5 text-sm outline-none focus:ring-2 focus:ring-blue-200"
            />
            <button onClick={joinBoard} disabled={!code.trim()} className="px-5 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-medium disabled:opacity-40">
              Присоединиться по коду
            </button>
          </div>
          <p className="text-xs text-gray-400 mt-2">Можно открыть доску другого пользователя по коду или по ссылке.</p>
        </div>

        {loading ? (
          <div className="text-center py-16 text-gray-400">Загрузка досок...</div>
        ) : boards.length === 0 ? (
          <div className="bg-white border rounded-2xl p-10 text-center text-gray-500">
            <LayoutGrid className="mx-auto mb-3 text-gray-300" size={36} />
            <p className="font-medium text-gray-700 mb-1">Пока нет досок</p>
            <p className="text-sm">Создайте первую доску или присоединитесь по коду.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {boards.map((board) => (
              <div key={board.id} className="bg-white border rounded-2xl p-4 shadow-sm hover:shadow-md transition-shadow flex flex-col">
                <div className="flex items-start gap-3">
                  <div className="w-11 h-11 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
                    <LayoutGrid size={22} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-gray-800 truncate">{board.title}</div>
                    <div className="text-xs text-gray-400 flex items-center gap-2 mt-0.5">
                      <span className="font-mono">{board.code}</span>
                      {board.role === "owner" ? <span className="bg-purple-50 text-purple-600 px-1.5 py-0.5 rounded">владелец</span> : <span className="bg-gray-100 text-gray-500 px-1.5 py-0.5 rounded">участник</span>}
                    </div>
                  </div>
                </div>
                <div className="text-[11px] text-gray-400 mt-3">
                  Обновлена {board.updated_at ? new Date(board.updated_at).toLocaleString("ru-RU") : "—"}
                </div>
                <div className="flex items-center gap-2 mt-4">
                  <Link href={`/boards/${board.id}`} className="flex-1 text-center bg-blue-600 text-white text-sm font-medium py-2 rounded-xl hover:bg-blue-700">
                    Открыть
                  </Link>
                  <button onClick={() => copyLink(board)} className="p-2 border rounded-xl text-gray-600 hover:bg-gray-50" title="Скопировать ссылку">
                    <Copy size={16} />
                  </button>
                  {board.is_owner && (
                    <button onClick={() => setDeleteTarget(board)} className="p-2 border rounded-xl text-red-500 hover:bg-red-50" title="Удалить">
                      <Trash2 size={16} />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {deleteTarget && (
        <div className="fixed inset-0 z-[120] bg-black/50 flex items-center justify-center p-4" onClick={() => !deleting && setDeleteTarget(null)}>
          <div className="bg-white rounded-2xl p-5 w-full max-w-sm shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <h3 className="font-bold text-lg text-gray-800 mb-1">Удалить доску?</h3>
            <p className="text-sm text-gray-500 mb-4">
              Доска «{deleteTarget.title}» и всё, что на ней нарисовано, будут удалены без возможности восстановления.
            </p>
            <div className="flex justify-end gap-2">
              <button onClick={() => setDeleteTarget(null)} disabled={deleting} className="px-4 py-2 rounded-xl border text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50">
                Отмена
              </button>
              <button onClick={deleteBoard} disabled={deleting} className="px-4 py-2 rounded-xl bg-red-600 text-white text-sm font-medium hover:bg-red-700 disabled:opacity-50">
                {deleting ? "Удаляем…" : "Удалить"}
              </button>
            </div>
          </div>
        </div>
      )}

      {createOpen && (
        <div className="fixed inset-0 z-[100] bg-black/50 flex items-center justify-center p-4" onClick={() => setCreateOpen(false)}>
          <div className="bg-white rounded-2xl p-5 w-full max-w-sm shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-bold text-lg text-gray-800">Новая доска</h3>
              <button onClick={() => setCreateOpen(false)} className="text-gray-400"><X size={20} /></button>
            </div>
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Название доски"
              className="w-full border rounded-xl px-4 py-2.5 text-sm outline-none mb-3"
              autoFocus
            />
            {error && <div className="text-sm text-red-500 mb-2">{error}</div>}
            <button onClick={createBoard} className="w-full py-2.5 rounded-xl bg-blue-600 text-white font-medium">Создать и открыть</button>
          </div>
        </div>
      )}
    </main>
  );
}
