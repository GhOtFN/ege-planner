import re
from datetime import datetime, timezone, timedelta
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from passlib.context import CryptContext
from sqlalchemy import String, cast, delete, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.activity.utils import log_action
from app.auth.deps import require_admin, require_superadmin
from app.auth.jwt import create_access_token
from app.bot.bot import bot
from app.chat.router import _conversation_payload, _serialize_messages
from app.db import get_db
from app.models import (
    ActivityEvent,
    Board,
    BoardMember,
    BotMessage,
    ChatAttachment,
    ChatMessage,
    Conversation,
    ConversationMember,
    RequestLog,
    Session,
    SiteSetting,
    Subject,
    Task,
    User,
)
from app.scheduler import send_push_to_user
from app.schemas import (
    AdminActionRequest,
    AdminPushReq,
    AdminTelegramReq,
    AdminUserUpdate,
    SiteButtonsUpdate,
)
from app.site import get_hidden_buttons, save_hidden_buttons, site_buttons_payload

router = APIRouter(prefix="/admin", tags=["admin"])
pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")


async def verify_password(password: str, user: User):
    if not pwd_context.verify(password, user.password_hash):
        raise HTTPException(403, "Неверный пароль")


def _user_label(user: User | None) -> str:
    if not user:
        return "Unknown"
    return user.username or user.email or str(user.id)


def _log_dict(log: ActivityEvent, users_map: dict[str, str]) -> dict:
    return {
        "id": str(log.id),
        "action": log.action,
        "actor_id": str(log.actor_id),
        "effective_user_id": str(log.effective_user_id),
        "actor_email": users_map.get(str(log.actor_id), "Unknown"),
        "effective_email": users_map.get(str(log.effective_user_id), "Unknown"),
        "is_impersonation": log.is_impersonation,
        "ip_address": log.ip_address,
        "user_agent": log.user_agent,
        "country": log.country,
        "region": log.region,
        "city": log.city,
        "device_type": log.device_type,
        "device_name": log.device_name,
        "os": log.os,
        "browser": log.browser,
        "method": log.method,
        "path": log.path,
        "status_code": log.status_code,
        "created_at": log.created_at.isoformat() if log.created_at else None,
        "entity_type": log.entity_type,
        "entity_id": str(log.entity_id) if log.entity_id else None,
        "before_state": log.before_state,
        "after_state": log.after_state,
    }


def _user_admin_dict(user: User) -> dict:
    return {
        "id": str(user.id),
        "email": user.email,
        "username": user.username,
        "role": user.role,
        "telegram_id": user.telegram_id,
        "telegram_linked": bool(user.telegram_id),
        "telegram_url": f"tg://user?id={user.telegram_id}" if user.telegram_id else None,
        "avatar_url": user.avatar_url,
        "timezone": user.timezone,
        "onboarded": bool(user.onboarded),
        "created_at": user.created_at.isoformat() if user.created_at else None,
    }


# ─────────────────────────── Пользователи ───────────────────────────

@router.get("/users")
async def list_users(
    q: str = "",
    current: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    """Все пользователи + поиск по логину, email, роли, Telegram ID."""
    stmt = select(User).order_by(User.created_at.desc())
    needle = q.strip().lower()
    if needle:
        like = f"%{needle}%"
        stmt = stmt.where(
            or_(
                func.lower(func.coalesce(User.username, "")).like(like),
                func.lower(func.coalesce(User.email, "")).like(like),
                func.lower(func.coalesce(User.role, "")).like(like),
                cast(User.telegram_id, String).like(like),
                cast(User.id, String).like(like),
            )
        )
    result = await db.execute(stmt)
    return [_user_admin_dict(u) for u in result.scalars().all()]


@router.get("/users/{user_id}/overview")
async def user_overview(
    user_id: UUID,
    current: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    """Карточка пользователя: действия, доски, чаты, статистика."""
    target = await db.get(User, user_id)
    if not target:
        raise HTTPException(404, "Пользователь не найден")

    # Действия пользователя (последние 100).
    events_res = await db.execute(
        select(ActivityEvent)
        .where(ActivityEvent.effective_user_id == target.id)
        .order_by(ActivityEvent.created_at.desc())
        .limit(100)
    )
    events = list(events_res.scalars().all())

    actor_ids = {e.actor_id for e in events if e.actor_id}
    users_map: dict[str, str] = {str(target.id): _user_label(target)}
    if actor_ids:
        actors_res = await db.execute(select(User).where(User.id.in_(actor_ids)))
        for actor in actors_res.scalars().all():
            users_map[str(actor.id)] = _user_label(actor)

    # Доски: владелец или участник.
    member_rows = (
        await db.execute(
            select(BoardMember.board_id, BoardMember.role).where(BoardMember.user_id == target.id)
        )
    ).all()
    role_map = {row[0]: row[1] for row in member_rows}
    if role_map:
        boards_res = await db.execute(
            select(Board)
            .where(or_(Board.owner_id == target.id, Board.id.in_(list(role_map.keys()))))
            .order_by(Board.updated_at.desc())
        )
    else:
        boards_res = await db.execute(
            select(Board).where(Board.owner_id == target.id).order_by(Board.updated_at.desc())
        )
    boards = list(boards_res.scalars().all())
    boards_count_map: dict = {}
    if boards:
        cnt_res = await db.execute(
            select(BoardMember.board_id, func.count(BoardMember.id))
            .where(BoardMember.board_id.in_([b.id for b in boards]))
            .group_by(BoardMember.board_id)
        )
        boards_count_map = {row[0]: row[1] for row in cnt_res.all()}

    boards_payload = []
    for board in boards:
        data = board.data or {}
        objects = data.get("objects") if isinstance(data.get("objects"), list) else (data.get("strokes") or [])
        boards_payload.append({
            "id": str(board.id),
            "title": board.title,
            "code": board.code,
            "share_token": board.share_token,
            "role": "owner" if board.owner_id == target.id else role_map.get(board.id, "editor"),
            "is_owner": board.owner_id == target.id,
            "objects_count": len(objects) if isinstance(objects, list) else 0,
            "members_count": boards_count_map.get(board.id, 0),
            "created_at": board.created_at.isoformat() if board.created_at else None,
            "updated_at": board.updated_at.isoformat() if board.updated_at else None,
        })

    # Чаты пользователя.
    convs_res = await db.execute(
        select(Conversation)
        .join(ConversationMember, ConversationMember.conversation_id == Conversation.id)
        .where(ConversationMember.user_id == target.id)
        .order_by(Conversation.updated_at.desc())
    )
    chats_payload = []
    for conv in convs_res.scalars().all():
        payload = await _conversation_payload(db, conv, target.id)
        members = payload.get("members") or []
        names = [m.get("username") or m.get("email") or m.get("id") for m in members]
        if conv.type == "direct":
            title = " ↔ ".join([n for n in names if n]) or "Личный чат"
        else:
            title = conv.title or ", ".join([n for n in names if n]) or "Группа"
        total_count = (
            await db.execute(
                select(func.count(ChatMessage.id)).where(
                    ChatMessage.conversation_id == conv.id,
                    ChatMessage.deleted_at.is_(None),
                )
            )
        ).scalar() or 0
        deleted_count = (
            await db.execute(
                select(func.count(ChatMessage.id)).where(
                    ChatMessage.conversation_id == conv.id,
                    ChatMessage.deleted_at.is_not(None),
                )
            )
        ).scalar() or 0
        chats_payload.append({
            "id": str(conv.id),
            "type": conv.type,
            "title": title,
            "avatar_url": conv.avatar_url,
            "message_count": total_count,
            "deleted_count": deleted_count,
            "updated_at": conv.updated_at.isoformat() if conv.updated_at else None,
        })

    subjects_count = (
        await db.execute(select(func.count(Subject.id)).where(Subject.user_id == target.id))
    ).scalar() or 0
    tasks_count = (
        await db.execute(select(func.count(Task.id)).where(Task.user_id == target.id))
    ).scalar() or 0
    requests_count = (
        await db.execute(select(func.count(RequestLog.id)).where(RequestLog.user_id == target.id))
    ).scalar() or 0

    return {
        "user": _user_admin_dict(target),
        "counts": {
            "boards": len(boards_payload),
            "chats": len(chats_payload),
            "subjects": subjects_count,
            "tasks": tasks_count,
            "events": len(events),
            "requests": requests_count,
        },
        "boards": boards_payload,
        "chats": chats_payload,
        "actions": [_log_dict(e, users_map) for e in events],
        "chats_full_access": current.role == "superadmin",
    }


@router.patch("/users/{user_id}")
async def admin_update_user(
    user_id: UUID,
    data: AdminUserUpdate,
    request: Request,
    current: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    """Главный админ может менять логин и пароль пользователя без входа в его аккаунт."""
    if current.role != "superadmin":
        raise HTTPException(404)
    target = await db.get(User, user_id)
    if not target:
        raise HTTPException(404, "Пользователь не найден")

    before_state = {"username": target.username}

    if data.username is not None:
        username = data.username.strip()
        if not re.fullmatch(r"[A-Za-z0-9_.-]{3,32}", username):
            raise HTTPException(400, "Логин: 3-32 символа, только буквы, цифры, точка, дефис и _")
        exists_res = await db.execute(
            select(User).where(func.lower(User.username) == username.lower(), User.id != target.id)
        )
        if exists_res.scalar_one_or_none():
            raise HTTPException(400, "Этот логин уже занят")
        target.username = username

    if data.password is not None:
        if len(data.password) < 6:
            raise HTTPException(400, "Пароль должен быть не короче 6 символов")
        target.password_hash = pwd_context.hash(data.password[:72])

    await log_action(
        request, db, "ADMIN_USER_UPDATE",
        entity_type="user", entity_id=str(target.id),
        before_state=before_state,
        after_state={"username": target.username, "password_changed": data.password is not None},
    )
    await db.commit()
    return {"ok": True, "username": target.username}


@router.delete("/users/{user_id}")
async def admin_delete_user(
    user_id: UUID,
    request: Request,
    current: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    """Удаление пользователя. Админ — только обычных пользователей; суперадмин — всех, кроме суперадминов."""
    target = await db.get(User, user_id)
    if not target:
        raise HTTPException(404, "Пользователь не найден")
    if target.id == current.id:
        raise HTTPException(400, "Нельзя удалить самого себя")
    if target.role == "superadmin":
        raise HTTPException(403, "Нельзя удалить суперадмина")
    if current.role == "admin" and target.role != "user":
        raise HTTPException(403, "Админ может удалять только обычных пользователей")

    label = _user_label(target)
    # Записи, которые не удаляются каскадом внешних ключей.
    await db.execute(
        delete(ActivityEvent).where(
            or_(ActivityEvent.actor_id == target.id, ActivityEvent.effective_user_id == target.id)
        )
    )
    await db.execute(
        update(Session).where(Session.impersonator_id == target.id).values(impersonator_id=None)
    )
    await db.execute(
        update(RequestLog).where(RequestLog.user_id == target.id).values(user_id=None)
    )
    await db.execute(
        update(RequestLog).where(RequestLog.actor_id == target.id).values(actor_id=None)
    )

    await db.delete(target)
    await log_action(
        request, db, "ADMIN_USER_DELETE",
        entity_type="user", entity_id=str(user_id),
        before_state={"username": target.username, "email": target.email, "role": target.role},
        after_state={"deleted": label},
    )
    await db.commit()
    return {"ok": True}


# ─────────────────────────── Журналы и поиск ───────────────────────────

@router.get("/logs")
async def get_logs(
    q: str = "",
    current: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    """Журнал действий с полнотекстовым поиском (пользователь, действие, IP, устройство, путь)."""
    actor = aliased(User)
    effective = aliased(User)
    stmt = (
        select(ActivityEvent, actor, effective)
        .join(actor, ActivityEvent.actor_id == actor.id)
        .join(effective, ActivityEvent.effective_user_id == effective.id)
        .order_by(ActivityEvent.created_at.desc())
    )
    needle = q.strip().lower()
    if needle:
        like = f"%{needle}%"
        stmt = stmt.where(
            or_(
                func.lower(func.coalesce(ActivityEvent.action, "")).like(like),
                func.lower(func.coalesce(ActivityEvent.ip_address, "")).like(like),
                func.lower(func.coalesce(ActivityEvent.country, "")).like(like),
                func.lower(func.coalesce(ActivityEvent.region, "")).like(like),
                func.lower(func.coalesce(ActivityEvent.city, "")).like(like),
                func.lower(func.coalesce(ActivityEvent.device_type, "")).like(like),
                func.lower(func.coalesce(ActivityEvent.device_name, "")).like(like),
                func.lower(func.coalesce(ActivityEvent.os, "")).like(like),
                func.lower(func.coalesce(ActivityEvent.browser, "")).like(like),
                func.lower(func.coalesce(ActivityEvent.method, "")).like(like),
                func.lower(func.coalesce(ActivityEvent.path, "")).like(like),
                func.lower(func.coalesce(ActivityEvent.entity_type, "")).like(like),
                cast(ActivityEvent.status_code, String).like(like),
                func.lower(func.coalesce(actor.username, "")).like(like),
                func.lower(func.coalesce(actor.email, "")).like(like),
                func.lower(func.coalesce(effective.username, "")).like(like),
                func.lower(func.coalesce(effective.email, "")).like(like),
            )
        )
    stmt = stmt.limit(300)
    rows = (await db.execute(stmt)).all()
    users_map: dict[str, str] = {}
    for _, a, e in rows:
        if a:
            users_map[str(a.id)] = _user_label(a)
        if e:
            users_map[str(e.id)] = _user_label(e)
    return [_log_dict(log, users_map) for log, _, _ in rows]


@router.get("/request-logs")
async def get_request_logs(
    q: str = "",
    current: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    """Полный журнал HTTP-запросов с поиском."""
    stmt = (
        select(RequestLog, User)
        .outerjoin(User, RequestLog.user_id == User.id)
        .order_by(RequestLog.created_at.desc())
    )
    needle = q.strip().lower()
    if needle:
        like = f"%{needle}%"
        stmt = stmt.where(
            or_(
                func.lower(func.coalesce(RequestLog.method, "")).like(like),
                func.lower(func.coalesce(RequestLog.path, "")).like(like),
                func.lower(func.coalesce(RequestLog.query, "")).like(like),
                cast(RequestLog.status_code, String).like(like),
                func.lower(func.coalesce(RequestLog.ip_address, "")).like(like),
                func.lower(func.coalesce(RequestLog.country, "")).like(like),
                func.lower(func.coalesce(RequestLog.region, "")).like(like),
                func.lower(func.coalesce(RequestLog.city, "")).like(like),
                func.lower(func.coalesce(RequestLog.device_type, "")).like(like),
                func.lower(func.coalesce(RequestLog.device_name, "")).like(like),
                func.lower(func.coalesce(RequestLog.os, "")).like(like),
                func.lower(func.coalesce(RequestLog.browser, "")).like(like),
                func.lower(func.coalesce(RequestLog.referer, "")).like(like),
                func.lower(func.coalesce(User.username, "")).like(like),
                func.lower(func.coalesce(User.email, "")).like(like),
            )
        )
    stmt = stmt.limit(300)
    rows = (await db.execute(stmt)).all()
    return [
        {
            "id": str(log.id),
            "user_id": str(log.user_id) if log.user_id else None,
            "user": _user_label(user) if user else "Гость",
            "method": log.method,
            "path": log.path,
            "query": log.query,
            "status_code": log.status_code,
            "duration_ms": round(log.duration_ms or 0, 1),
            "ip_address": log.ip_address,
            "country": log.country,
            "region": log.region,
            "city": log.city,
            "device_type": log.device_type,
            "device_name": log.device_name,
            "os": log.os,
            "browser": log.browser,
            "user_agent": log.user_agent,
            "referer": log.referer,
            "accept_language": log.accept_language,
            "is_impersonation": log.is_impersonation,
            "created_at": log.created_at.isoformat() if log.created_at else None,
        }
        for log, user in rows
    ]


# ─────────────────────────── Вход под пользователем / роли ───────────────────────────

@router.post("/impersonate/{user_id}")
async def impersonate(
    user_id: UUID,
    request: Request,
    current: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    """Вход администратора под пользователем — без запроса пароля."""
    target = await db.get(User, user_id)
    if not target:
        raise HTTPException(404, "Пользователь не найден")
    if current.role == "admin" and target.role != "user":
        raise HTTPException(403, "Админ может входить только под обычными пользователями")
    if current.role == "superadmin" and target.role == "superadmin":
        raise HTTPException(400, "Нельзя войти под другим суперадмином")
    if current.id == target.id:
        raise HTTPException(400, "Нельзя войти под самим собой")

    session = Session(
        user_id=target.id,
        impersonator_id=current.id,
        is_impersonation=True,
        refresh_token_hash="impersonation",
        expires_at=datetime.now(timezone.utc) + timedelta(minutes=30),
    )
    db.add(session)
    await log_action(request, db, "IMPERSONATION_START", entity_type="user", entity_id=str(target.id))
    await db.commit()

    token = create_access_token(str(target.id), impersonator_id=str(current.id))
    return {
        "access_token": token,
        "target_user": {
            "id": str(target.id),
            "username": target.username,
            "email": target.email,
            "role": target.role,
        },
    }


@router.post("/grant-admin/{user_id}")
async def grant_admin(
    user_id: UUID,
    data: AdminActionRequest,
    request: Request,
    current: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    await verify_password(data.password, current)
    target = await db.get(User, user_id)
    if not target:
        raise HTTPException(404)
    if target.role == "superadmin":
        raise HTTPException(400, "Нельзя менять роль суперадмина")

    target.role = "admin"
    await log_action(request, db, "ADMIN_GRANT", entity_id=str(target.id))
    await db.commit()
    return {"ok": True}


@router.post("/revoke-admin/{user_id}")
async def revoke_admin(
    user_id: UUID,
    data: AdminActionRequest,
    request: Request,
    current: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    await verify_password(data.password, current)
    target = await db.get(User, user_id)
    if not target:
        raise HTTPException(404)
    if target.role == "superadmin":
        raise HTTPException(400, "Нельзя менять роль суперадмина")

    target.role = "user"
    await log_action(request, db, "ADMIN_REVOKE", entity_id=str(target.id))
    await db.commit()
    return {"ok": True}


# ─────────────────────────── Бот / Push ───────────────────────────

@router.get("/bot-messages/{user_id}")
async def get_bot_messages(
    user_id: UUID,
    current: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    res = await db.execute(
        select(BotMessage)
        .where(BotMessage.user_id == user_id)
        .order_by(BotMessage.created_at.asc())
        .limit(300)
    )
    return [
        {"id": str(m.id), "direction": m.direction, "text": m.text, "created_at": m.created_at.isoformat()}
        for m in res.scalars().all()
    ]


@router.post("/send-push/{user_id}")
async def admin_send_push(
    user_id: UUID,
    data: AdminPushReq,
    request: Request,
    current: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    await send_push_to_user(user_id, data.title, data.body)
    await log_action(
        request, db, "ADMIN_SEND_PUSH",
        entity_type="user", entity_id=str(user_id),
        after_state={"title": data.title, "body": data.body},
    )
    await db.commit()
    return {"ok": True}


@router.post("/send-telegram/{user_id}")
async def admin_send_telegram(
    user_id: UUID,
    data: AdminTelegramReq,
    request: Request,
    current: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    target = await db.get(User, user_id)
    if not target or not target.telegram_id:
        raise HTTPException(400, "У пользователя не привязан Telegram")
    try:
        await bot.send_message(target.telegram_id, data.text)
        db.add(BotMessage(user_id=user_id, telegram_id=target.telegram_id, direction="out", text=f"[Админ] {data.text}"))
        await log_action(
            request, db, "ADMIN_SEND_TELEGRAM",
            entity_type="user", entity_id=str(user_id),
            after_state={"text": data.text},
        )
        await db.commit()
    except Exception as e:
        raise HTTPException(500, f"Ошибка: {e}")
    return {"ok": True}


# ─────────────────────────── Хранилища: доски и файлы ───────────────────────────

@router.get("/boards")
async def admin_list_boards(
    q: str = "",
    current: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    """Хранилище всех досок сайта."""
    owner = aliased(User)
    stmt = select(Board, owner).join(owner, Board.owner_id == owner.id).order_by(Board.updated_at.desc())
    needle = q.strip().lower()
    if needle:
        like = f"%{needle}%"
        stmt = stmt.where(
            or_(
                func.lower(func.coalesce(Board.title, "")).like(like),
                func.lower(func.coalesce(Board.code, "")).like(like),
                func.lower(func.coalesce(owner.username, "")).like(like),
                func.lower(func.coalesce(owner.email, "")).like(like),
                cast(owner.id, String).like(like),
            )
        )
    rows = (await db.execute(stmt.limit(500))).all()
    board_ids = [board.id for board, _ in rows]
    members_map: dict = {}
    if board_ids:
        cnt_res = await db.execute(
            select(BoardMember.board_id, func.count(BoardMember.id))
            .where(BoardMember.board_id.in_(board_ids))
            .group_by(BoardMember.board_id)
        )
        members_map = {row[0]: row[1] for row in cnt_res.all()}

    result = []
    for board, own in rows:
        data = board.data or {}
        objects = data.get("objects") if isinstance(data.get("objects"), list) else (data.get("strokes") or [])
        if not isinstance(objects, list):
            objects = []
        result.append({
            "id": str(board.id),
            "title": board.title,
            "code": board.code,
            "share_token": board.share_token,
            "owner": _user_label(own),
            "owner_id": str(own.id),
            "members_count": members_map.get(board.id, 0),
            "objects_count": len(objects),
            "size_bytes": len(str(data).encode("utf-8")),
            "created_at": board.created_at.isoformat() if board.created_at else None,
            "updated_at": board.updated_at.isoformat() if board.updated_at else None,
        })
    return result


@router.get("/files")
async def admin_list_files(
    q: str = "",
    current: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    """Хранилище файлов, отправленных/загруженных в чатах."""
    stmt = (
        select(ChatAttachment, User, ChatMessage, Conversation)
        .join(User, ChatAttachment.uploader_id == User.id)
        .outerjoin(ChatMessage, ChatAttachment.message_id == ChatMessage.id)
        .outerjoin(Conversation, ChatMessage.conversation_id == Conversation.id)
        .order_by(ChatAttachment.created_at.desc())
    )
    needle = q.strip().lower()
    if needle:
        like = f"%{needle}%"
        stmt = stmt.where(
            or_(
                func.lower(func.coalesce(ChatAttachment.name, "")).like(like),
                func.lower(func.coalesce(ChatAttachment.mime, "")).like(like),
                func.lower(func.coalesce(ChatAttachment.kind, "")).like(like),
                func.lower(func.coalesce(User.username, "")).like(like),
                func.lower(func.coalesce(User.email, "")).like(like),
                func.lower(func.coalesce(Conversation.title, "")).like(like),
            )
        )
    rows = (await db.execute(stmt.limit(500))).all()

    # Названия чатов (кэшируем по conversation_id).
    chat_titles: dict[UUID, str] = {}
    for _, _, _, conv in rows:
        if conv and conv.id not in chat_titles:
            title = conv.title
            if not title:
                members_res = await db.execute(
                    select(User)
                    .join(ConversationMember, ConversationMember.user_id == User.id)
                    .where(ConversationMember.conversation_id == conv.id)
                )
                names = [_user_label(u) for u in members_res.scalars().all()]
                title = " ↔ ".join(names) if conv.type == "direct" else (", ".join(names) or "Группа")
            chat_titles[conv.id] = title or "Чат"

    result = []
    total_size = 0
    for att, uploader, msg, conv in rows:
        total_size += att.size or 0
        result.append({
            "id": str(att.id),
            "url": att.url,
            "name": att.name,
            "mime": att.mime,
            "size": att.size,
            "kind": att.kind,
            "created_at": att.created_at.isoformat() if att.created_at else None,
            "message_id": str(att.message_id) if att.message_id else None,
            "message_deleted": bool(msg and msg.deleted_at is not None),
            "conversation_id": str(conv.id) if conv else None,
            "conversation_title": chat_titles.get(conv.id) if conv else None,
            "uploader": {
                "id": str(uploader.id),
                "username": uploader.username,
                "email": uploader.email,
                "avatar_url": uploader.avatar_url,
            },
        })
    return {"files": result, "total": len(result), "total_size": total_size}


# ─────────────────────────── Чаты платформы (только суперадмин) ───────────────────────────

@router.get("/chats")
async def admin_list_chats(
    q: str = "",
    current: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    """Все чаты платформы + ключи шифрования. Доступно только суперадмину."""
    stmt = select(Conversation).order_by(Conversation.updated_at.desc())
    needle = q.strip().lower()
    if needle:
        like = f"%{needle}%"
        member_match = (
            select(ConversationMember.conversation_id)
            .join(User, ConversationMember.user_id == User.id)
            .where(
                or_(
                    func.lower(func.coalesce(User.username, "")).like(like),
                    func.lower(func.coalesce(User.email, "")).like(like),
                    cast(User.id, String).like(like),
                )
            )
        )
        stmt = stmt.where(
            or_(
                func.lower(func.coalesce(Conversation.title, "")).like(like),
                Conversation.id.in_(member_match),
            )
        )
    convs = (await db.execute(stmt.limit(500))).scalars().all()
    result = []
    for conv in convs:
        members_res = await db.execute(
            select(ConversationMember, User)
            .join(User, ConversationMember.user_id == User.id)
            .where(ConversationMember.conversation_id == conv.id)
        )
        members = list(members_res.all())
        item = await _conversation_payload(db, conv, current.id, members)
        if conv.type == "direct":
            names = [user.username or user.email or str(user.id) for _, user in members]
            item["title"] = " ↔ ".join(names) or "Личный чат"
        count = await db.execute(
            select(func.count(ChatMessage.id)).where(
                ChatMessage.conversation_id == conv.id,
                ChatMessage.deleted_at.is_(None),
            )
        )
        deleted = await db.execute(
            select(func.count(ChatMessage.id)).where(
                ChatMessage.conversation_id == conv.id,
                ChatMessage.deleted_at.is_not(None),
            )
        )
        item["encryption_key"] = conv.encryption_key
        item["message_count"] = count.scalar() or 0
        item["deleted_count"] = deleted.scalar() or 0
        result.append(item)
    return result


@router.get("/chats/{conversation_id}/messages")
async def admin_chat_messages(
    conversation_id: UUID,
    current: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    conv = await db.get(Conversation, conversation_id)
    if not conv:
        raise HTTPException(404, "Чат не найден")
    res = await db.execute(
        select(ChatMessage)
        .where(ChatMessage.conversation_id == conversation_id)
        .order_by(ChatMessage.created_at.asc())
        .limit(2000)
    )
    return {
        "encryption_key": conv.encryption_key,
        "messages": await _serialize_messages(db, conv, list(res.scalars().all()), admin=True),
    }


# ─────────────────────────── Кнопки сайта (только суперадмин) ───────────────────────────

@router.get("/site-buttons")
async def admin_get_site_buttons(
    current: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    """Список кнопок сайта и какие из них скрыты. Только суперадмин."""
    hidden = await get_hidden_buttons(db)
    return site_buttons_payload(hidden)


@router.patch("/site-buttons")
async def admin_update_site_buttons(
    data: SiteButtonsUpdate,
    request: Request,
    current: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    """Скрыть/показать кнопки сайта для всех пользователей. Только суперадмин."""
    before = await get_hidden_buttons(db)
    hidden = await save_hidden_buttons(db, data.hidden)
    await log_action(
        request, db, "SITE_BUTTONS_UPDATE",
        entity_type="site", entity_id="buttons",
        before_state={"hidden": before},
        after_state={"hidden": hidden},
    )
    await db.commit()
    return site_buttons_payload(hidden)
