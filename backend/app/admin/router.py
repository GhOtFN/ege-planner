from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from passlib.context import CryptContext
from uuid import UUID
from datetime import datetime, timezone, timedelta
from app.db import get_db
from app.models import User, Session, ActivityEvent, RequestLog
from app.auth.deps import require_admin, require_superadmin
from app.auth.jwt import create_access_token
from app.schemas import AdminActionRequest
from app.activity.utils import log_action
from app.models import BotMessage, Conversation, ConversationMember, ChatMessage
from app.schemas import AdminPushReq, AdminTelegramReq, AdminUserUpdate, SiteButtonsUpdate
from app.site import get_hidden_buttons, save_hidden_buttons, site_buttons_payload
from app.bot.bot import bot
from app.scheduler import send_push_to_user
from app.chat.router import _conversation_payload, _serialize_messages
from sqlalchemy import func
import re

router = APIRouter(prefix="/admin", tags=["admin"])
pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")

async def verify_password(password: str, user: User):
    if not pwd_context.verify(password, user.password_hash):
        raise HTTPException(403, "Неверный пароль")

@router.get("/users")
async def list_users(current: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(User).order_by(User.created_at.desc()))
    users = result.scalars().all()
    return [
        {
            "id": str(u.id),
            "email": u.email,
            "username": u.username,
            "role": u.role,
            "telegram_id": u.telegram_id,
            "created_at": u.created_at.isoformat() if u.created_at else None,
        }
        for u in users
    ]

def _user_label(user: User | None) -> str:
    if not user:
        return "Unknown"
    return user.username or user.email or str(user.id)

@router.get("/logs")
async def get_logs(current: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    # Достаем последние события с именами пользователей
    result = await db.execute(
        select(ActivityEvent)
        .order_by(ActivityEvent.created_at.desc())
        .limit(300)
    )
    logs = result.scalars().all()
    
    users_res = await db.execute(select(User))
    users = users_res.scalars().all()
    users_map = {str(u.id): _user_label(u) for u in users}
    
    return [
        {
            "id": str(log.id),
            "action": log.action,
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
            "created_at": log.created_at.isoformat(),
            "entity_type": log.entity_type,
            "entity_id": str(log.entity_id) if log.entity_id else None,
            "before_state": log.before_state,
            "after_state": log.after_state,
        }
        for log in logs
    ]

@router.get("/request-logs")
async def get_request_logs(current: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    """Полный журнал HTTP-запросов (включая неудачные входы)."""
    result = await db.execute(
        select(RequestLog).order_by(RequestLog.created_at.desc()).limit(300)
    )
    logs = result.scalars().all()

    user_ids = {log.user_id for log in logs if log.user_id}
    users_map = {}
    if user_ids:
        users_res = await db.execute(select(User).where(User.id.in_(user_ids)))
        users_map = {str(u.id): _user_label(u) for u in users_res.scalars().all()}

    return [
        {
            "id": str(log.id),
            "user": users_map.get(str(log.user_id), "Гость") if log.user_id else "Гость",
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
            "created_at": log.created_at.isoformat(),
        }
        for log in logs
    ]

@router.post("/impersonate/{user_id}")
async def impersonate(user_id: UUID, data: AdminActionRequest, request: Request, current: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    await verify_password(data.password, current)
    target = await db.get(User, user_id)
    if not target: raise HTTPException(404, "Пользователь не найден")
    if current.role == "admin" and target.role != "user": raise HTTPException(403, "Админ может входить только под обычными пользователями")
    if current.id == target.id: raise HTTPException(400, "Нельзя войти под самим собой")

    session = Session(
        user_id=target.id, impersonator_id=current.id, is_impersonation=True,
        refresh_token_hash="impersonation", expires_at=datetime.now(timezone.utc) + timedelta(minutes=30),
    )
    db.add(session)
    await log_action(request, db, "IMPERSONATION_START", entity_id=str(target.id))
    await db.commit()
    
    token = create_access_token(str(target.id), impersonator_id=str(current.id))
    return {"access_token": token, "target_user": {"id": str(target.id), "email": target.email}}

@router.post("/grant-admin/{user_id}")
async def grant_admin(user_id: UUID, data: AdminActionRequest, request: Request, current: User = Depends(require_superadmin), db: AsyncSession = Depends(get_db)):
    await verify_password(data.password, current)
    target = await db.get(User, user_id)
    if not target: raise HTTPException(404)
    if target.role == "superadmin": raise HTTPException(400, "Нельзя менять роль суперадмина")
    
    target.role = "admin"
    await log_action(request, db, "ADMIN_GRANT", entity_id=str(target.id))
    await db.commit()
    return {"ok": True}

@router.post("/revoke-admin/{user_id}")
async def revoke_admin(user_id: UUID, data: AdminActionRequest, request: Request, current: User = Depends(require_superadmin), db: AsyncSession = Depends(get_db)):
    await verify_password(data.password, current)
    target = await db.get(User, user_id)
    if not target: raise HTTPException(404)
    if target.role == "superadmin": raise HTTPException(400, "Нельзя менять роль суперадмина")
    
    target.role = "user"
    await log_action(request, db, "ADMIN_REVOKE", entity_id=str(target.id))
    await db.commit()
    return {"ok": True}
@router.get("/bot-messages/{user_id}")
async def get_bot_messages(user_id: UUID, current: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    res = await db.execute(
        select(BotMessage).where(BotMessage.user_id == user_id)
        .order_by(BotMessage.created_at.asc()).limit(300)
    )
    return [{"id": str(m.id), "direction": m.direction, "text": m.text, "created_at": m.created_at.isoformat()} for m in res.scalars().all()]

@router.post("/send-push/{user_id}")
async def admin_send_push(
    user_id: UUID,
    data: AdminPushReq,
    request: Request,
    current: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    await send_push_to_user(user_id, data.title, data.body)
    await log_action(request, db, "ADMIN_SEND_PUSH", entity_type="user", entity_id=str(user_id),
                     after_state={"title": data.title, "body": data.body})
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
        await log_action(request, db, "ADMIN_SEND_TELEGRAM", entity_type="user", entity_id=str(user_id),
                         after_state={"text": data.text})
        await db.commit()
    except Exception as e:
        raise HTTPException(500, f"Ошибка: {e}")
    return {"ok": True}


@router.patch("/users/{user_id}")
async def admin_update_user(
    user_id: UUID,
    data: AdminUserUpdate,
    request: Request,
    current: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    """Главный админ может менять логин и пароль пользователя без входа в его аккаунт."""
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


@router.get("/chats")
async def admin_list_chats(
    current: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    """Все чаты платформы + ключи шифрования. Доступно администратору."""
    convs_res = await db.execute(select(Conversation).order_by(Conversation.updated_at.desc()))
    convs = convs_res.scalars().all()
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
            select(func.count(ChatMessage.id)).where(ChatMessage.conversation_id == conv.id)
        )
        item["encryption_key"] = conv.encryption_key
        item["message_count"] = count.scalar() or 0
        result.append(item)
    return result


@router.get("/chats/{conversation_id}/messages")
async def admin_chat_messages(
    conversation_id: UUID,
    current: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    conv = await db.get(Conversation, conversation_id)
    if not conv:
        raise HTTPException(404, "Чат не найден")
    res = await db.execute(
        select(ChatMessage)
        .where(ChatMessage.conversation_id == conversation_id)
        .order_by(ChatMessage.created_at.asc())
        .limit(1000)
    )
    return {
        "encryption_key": conv.encryption_key,
        "messages": await _serialize_messages(db, conv, list(res.scalars().all())),
    }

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
