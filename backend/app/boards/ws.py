"""WebSocket-комнаты досок: трансляция объектов, курсоров и лазера в реальном времени."""
import asyncio
from collections import defaultdict
from uuid import UUID

from fastapi import WebSocket


class BoardConnectionManager:
    def __init__(self) -> None:
        self.rooms: dict[UUID, set[WebSocket]] = defaultdict(set)
        self._send_locks: dict[WebSocket, asyncio.Lock] = {}
        # Кто подключён через каждый сокет и последнее presence-состояние.
        self._meta: dict[WebSocket, dict] = {}
        self.presence: dict[UUID, dict[str, dict]] = defaultdict(dict)

    async def connect(self, board_id: UUID, websocket: WebSocket, user_id: str = "", name: str = "") -> None:
        await websocket.accept()
        self.rooms[board_id].add(websocket)
        self._send_locks[websocket] = asyncio.Lock()
        self._meta[websocket] = {"board_id": board_id, "user_id": user_id, "name": name}

    def update_presence(self, board_id: UUID, websocket: WebSocket, payload: dict) -> None:
        meta = self._meta.get(websocket)
        if not meta or not meta.get("user_id"):
            return
        self.presence[board_id][meta["user_id"]] = payload

    def snapshot_presence(self, board_id: UUID) -> list[dict]:
        return list(self.presence.get(board_id, {}).values())

    async def disconnect(self, board_id: UUID, websocket: WebSocket) -> None:
        self._send_locks.pop(websocket, None)
        meta = self._meta.pop(websocket, None)
        sockets = self.rooms.get(board_id)
        if sockets is not None:
            sockets.discard(websocket)
            if not sockets:
                self.rooms.pop(board_id, None)
        if not meta or not meta.get("user_id"):
            return
        uid = meta["user_id"]
        # Если у пользователя осталось другое открытое соединение с этой доской,
        # не убираем его курсор.
        still_here = any(
            m.get("user_id") == uid for m in self._meta.values() if m.get("board_id") == board_id
        )
        if still_here:
            return
        self.presence.get(board_id, {}).pop(uid, None)
        try:
            await self.broadcast(board_id, {"type": "leave", "user_id": uid})
        except Exception:
            pass

    async def _send(self, websocket: WebSocket, payload: dict) -> None:
        lock = self._send_locks.get(websocket)
        if not lock:
            raise RuntimeError("disconnected")
        async with lock:
            await websocket.send_json(payload)

    async def broadcast(self, board_id: UUID, payload: dict, exclude: WebSocket | None = None) -> None:
        sockets = [ws for ws in list(self.rooms.get(board_id, set())) if ws is not exclude]
        if not sockets:
            return
        # Рассылаем параллельно: медленный клиент не задерживает остальных.
        # Блокировка на сокет сохраняет порядок сообщений.
        results = await asyncio.gather(
            *(self._send(ws, payload) for ws in sockets),
            return_exceptions=True,
        )
        for ws, result in zip(sockets, results):
            if isinstance(result, Exception):
                await self.disconnect(board_id, ws)


board_manager = BoardConnectionManager()
