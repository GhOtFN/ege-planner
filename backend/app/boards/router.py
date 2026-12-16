import asyncio
import secrets
import string
from collections import defaultdict
from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.jwt import decode_access
from app.boards.ws import board_manager
from app.db import async_session, get_db
from app.models import Board, BoardMember, User

router = APIRouter(prefix="/boards", tags=["boards"])


class BoardCreate(BaseModel):
    title: str = "Новая доска"


class BoardJoin(BaseModel):
    code: str


class BoardDataUpdate(BaseModel):
    data: dict = Field(default_factory=dict)


def _generate_code() -> str:
    alphabet = string.ascii_uppercase + string.digits
    return "".join(secrets.choice(alphabet) for _ in range(6))


def _board_dict(board: Board) -> dict:
    return {
        "id": str(board.id),
        "title": board.title,
        "code": board.code,
        "share_token": board.share_token,
        "owner_id": str(board.owner_id),
        "data": board.data or {},
        "created_at": board.created_at.isoformat() if board.created_at else None,
        "updated_at": board.updated_at.isoformat() if board.updated_at else None,
    }


async def _member_role(db: AsyncSession, board_id: UUID, user_id: UUID) -> str | None:
    res = await db.execute(
        select(BoardMember).where(
            BoardMember.board_id == board_id,
            BoardMember.user_id == user_id,
        )
    )
    member = res.scalar_one_or_none()
    return member.role if member else None


# Запись штрихов из WebSocket идёт последовательно, чтобы одновременные
# рисующие не затирали изменения друг друга.
_board_locks: dict[UUID, asyncio.Lock] = defaultdict(asyncio.Lock)


# Запись изменений идёт последовательно в фоне, чтобы медленная БД не
# задерживала трансляцию штрихов другим участникам.
_persist_queues: dict[UUID, asyncio.Queue] = {}
_persist_workers: dict[UUID, asyncio.Task] = {}


async def _persist_board_event(board_id: UUID, event: str, payload: dict) -> None:
    async with _board_locks[board_id]:
        async with async_session() as db:
            board = await db.get(Board, board_id)
            if not board:
                return
            data = dict(board.data or {})
            strokes = list(data.get("strokes") or [])
            if event == "stroke" and payload.get("stroke"):
                stroke = payload["stroke"]
                stroke_id = stroke.get("id")
                if not stroke_id or not any(item.get("id") == stroke_id for item in strokes):
                    strokes.append(stroke)
            elif event == "undo":
                if strokes:
                    strokes.pop()
            elif event == "clear":
                strokes = []
            elif event == "snapshot":
                strokes = list(payload.get("strokes") or [])
            else:
                return
            data["strokes"] = strokes
            board.data = data
            board.updated_at = datetime.now(timezone.utc)
            await db.commit()


async def _persist_worker(board_id: UUID) -> None:
    queue = _persist_queues[board_id]
    try:
        while True:
            event, payload = await queue.get()
            try:
                await _persist_board_event(board_id, event, payload)
            except Exception as exc:
                print("--> [BOARD PERSIST ERROR]", exc)
            finally:
                queue.task_done()
    except asyncio.CancelledError:
        pass


def _enqueue_persist(board_id: UUID, event: str, payload: dict) -> None:
    """Ставит событие в очередь записи (порядок сохраняется)."""
    queue = _persist_queues.get(board_id)
    if queue is None:
        queue = asyncio.Queue()
        _persist_queues[board_id] = queue
        _persist_workers[board_id] = asyncio.create_task(_persist_worker(board_id))
    queue.put_nowait((event, dict(payload)))


async def _ensure_access(db: AsyncSession, board: Board, user: User, token: str | None) -> str:
    role = await _member_role(db, board.id, user.id)
    if role:
        return role
    if token and secrets.compare_digest(token, board.share_token):
        db.add(BoardMember(board_id=board.id, user_id=user.id, role="editor"))
        await db.commit()
        return "editor"
    raise HTTPException(403, "Нет доступа к доске")


@router.get("")
async def list_boards(
    current: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    member_res = await db.execute(
        select(BoardMember.board_id, BoardMember.role).where(BoardMember.user_id == current.id)
    )
    roles = {row[0]: row[1] for row in member_res.all()}
    if not roles:
        return []
    boards_res = await db.execute(
        select(Board).where(Board.id.in_(list(roles.keys()))).order_by(Board.updated_at.desc())
    )
    result = []
    for board in boards_res.scalars().all():
        item = _board_dict(board)
        item["role"] = roles.get(board.id, "editor")
        item["is_owner"] = board.owner_id == current.id
        result.append(item)
    return result


@router.post("")
async def create_board(
    data: BoardCreate,
    current: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    title = (data.title or "").strip() or "Новая доска"
    for _ in range(10):
        code = _generate_code()
        exists = await db.execute(select(Board.id).where(Board.code == code))
        if not exists.scalar_one_or_none():
            break
    else:
        raise HTTPException(500, "Не удалось создать код доски")

    board = Board(
        owner_id=current.id,
        title=title,
        code=code,
        share_token=secrets.token_urlsafe(18),
        data={},
        created_at=datetime.now(timezone.utc),
        updated_at=datetime.now(timezone.utc),
    )
    db.add(board)
    await db.flush()
    db.add(BoardMember(board_id=board.id, user_id=current.id, role="owner"))
    await db.commit()
    await db.refresh(board)
    item = _board_dict(board)
    item["role"] = "owner"
    item["is_owner"] = True
    return item


@router.post("/join")
async def join_board(
    data: BoardJoin,
    current: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    code = data.code.strip().upper()
    res = await db.execute(select(Board).where(Board.code == code))
    board = res.scalar_one_or_none()
    if not board:
        raise HTTPException(404, "Доска с таким кодом не найдена")

    role = await _member_role(db, board.id, current.id)
    if not role:
        db.add(BoardMember(board_id=board.id, user_id=current.id, role="editor"))
        await db.commit()
        role = "editor"
    item = _board_dict(board)
    item["role"] = role
    item["is_owner"] = board.owner_id == current.id
    return item


@router.get("/{board_id}")
async def get_board(
    board_id: UUID,
    token: str | None = Query(None),
    current: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    board = await db.get(Board, board_id)
    if not board:
        raise HTTPException(404, "Доска не найдена")
    role = await _ensure_access(db, board, current, token)
    item = _board_dict(board)
    item["role"] = role
    item["is_owner"] = board.owner_id == current.id
    return item


@router.put("/{board_id}/data")
async def save_board_data(
    board_id: UUID,
    data: BoardDataUpdate,
    current: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    board = await db.get(Board, board_id)
    if not board:
        raise HTTPException(404, "Доска не найдена")
    await _ensure_access(db, board, current, None)
    async with _board_locks[board_id]:
        merged = dict(board.data or {})
        merged.update(data.data)
        board.data = merged
        board.updated_at = datetime.now(timezone.utc)
        await db.commit()
    return {"ok": True, "updated_at": board.updated_at.isoformat()}


@router.delete("/{board_id}")
async def delete_board(
    board_id: UUID,
    current: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    board = await db.get(Board, board_id)
    if not board:
        raise HTTPException(404, "Доска не найдена")
    if board.owner_id != current.id:
        raise HTTPException(403, "Удалить доску может только владелец")
    await db.delete(board)
    await db.commit()
    return {"ok": True}


@router.websocket("/ws/{board_id}")
async def board_websocket(
    websocket: WebSocket,
    board_id: UUID,
    token: str = Query(...),
    share: str | None = Query(None),
):
    """Рисование в реальном времени: штрихи одного участника сразу видны остальным."""
    payload = decode_access(token)
    if not payload:
        await websocket.close(code=1008)
        return
    try:
        user_id = UUID(str(payload["sub"]))
    except (KeyError, ValueError, TypeError):
        await websocket.close(code=1008)
        return

    async with async_session() as db:
        user = await db.get(User, user_id)
        board = await db.get(Board, board_id)
        if not user or not board:
            await websocket.close(code=1008)
            return

        role = await _member_role(db, board_id, user_id)
        if not role and share and secrets.compare_digest(share, board.share_token):
            db.add(BoardMember(board_id=board_id, user_id=user_id, role="editor"))
            await db.commit()
            role = "editor"
        if not role:
            await websocket.close(code=1008)
            return

        snapshot = list((board.data or {}).get("strokes", []))

    await board_manager.connect(board_id, websocket)
    try:
        await websocket.send_json({"type": "connected", "board_id": str(board_id)})
        # Снимок отправляем всегда (даже пустой), чтобы после переподключения
        # клиент сбросил устаревшие штрихи.
        await websocket.send_json({"type": "snapshot", "strokes": snapshot})
        while True:
            data = await websocket.receive_json()
            event = data.get("type")
            if event == "ping":
                await websocket.send_json({"type": "pong"})
            elif event in ("stroke", "stroke_live", "stroke_cancel", "undo", "clear", "snapshot"):
                payload_out = dict(data)
                payload_out["sender"] = str(user_id)
                # Сначала рассылаем всем — второй участник видит штрих мгновенно,
                # и только потом (в фоне) сохраняем в БД.
                await board_manager.broadcast(board_id, payload_out, exclude=websocket)
                if event not in ("stroke_live", "stroke_cancel"):
                    _enqueue_persist(board_id, event, data)
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        board_manager.disconnect(board_id, websocket)
