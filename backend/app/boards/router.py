import secrets
import string
from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.db import get_db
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
    board.data = data.data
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
