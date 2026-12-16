"""WebSocket-комнаты досок: трансляция штрихов между участниками в реальном времени."""
import asyncio
from collections import defaultdict
from uuid import UUID

from fastapi import WebSocket


class BoardConnectionManager:
    def __init__(self) -> None:
        self.rooms: dict[UUID, set[WebSocket]] = defaultdict(set)
        self._send_locks: dict[WebSocket, asyncio.Lock] = {}

    async def connect(self, board_id: UUID, websocket: WebSocket) -> None:
        await websocket.accept()
        self.rooms[board_id].add(websocket)
        self._send_locks[websocket] = asyncio.Lock()

    def disconnect(self, board_id: UUID, websocket: WebSocket) -> None:
        self._send_locks.pop(websocket, None)
        sockets = self.rooms.get(board_id)
        if not sockets:
            return
        sockets.discard(websocket)
        if not sockets:
            self.rooms.pop(board_id, None)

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
                self.disconnect(board_id, ws)


board_manager = BoardConnectionManager()
