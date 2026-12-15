"""WebSocket-комнаты досок: трансляция штрихов между участниками в реальном времени."""
from collections import defaultdict
from uuid import UUID

from fastapi import WebSocket


class BoardConnectionManager:
    def __init__(self) -> None:
        self.rooms: dict[UUID, set[WebSocket]] = defaultdict(set)

    async def connect(self, board_id: UUID, websocket: WebSocket) -> None:
        await websocket.accept()
        self.rooms[board_id].add(websocket)

    def disconnect(self, board_id: UUID, websocket: WebSocket) -> None:
        sockets = self.rooms.get(board_id)
        if not sockets:
            return
        sockets.discard(websocket)
        if not sockets:
            self.rooms.pop(board_id, None)

    async def broadcast(self, board_id: UUID, payload: dict, exclude: WebSocket | None = None) -> None:
        for websocket in list(self.rooms.get(board_id, set())):
            if websocket is exclude:
                continue
            try:
                await websocket.send_json(payload)
            except Exception:
                self.disconnect(board_id, websocket)


board_manager = BoardConnectionManager()
