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
from app.models import BotMessage
from app.schemas import AdminPushReq, AdminTelegramReq
from app.bot.bot import bot
from app.scheduler import send_push_to_user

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
