from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import select, func, or_
from sqlalchemy.ext.asyncio import AsyncSession
from passlib.context import CryptContext
from datetime import datetime, timezone, timedelta
from app.db import get_db
from app.models import User, Session, TelegramLinkCode, TelegramAuthToken, PushSubscription, Subject
from app.schemas import (
    UserRegister, UserLogin, TokenResponse, RefreshRequest, 
    UserUpdate, TelegramLinkRequest, PasswordChange, PushSubscriptionCreate, OnboardingComplete
)
from app.auth.jwt import create_access_token, create_refresh_token, decode_refresh
from app.auth.deps import get_current_user
from app.bot.bot import bot, send_notification, get_bot_username
from app.activity.utils import log_action
from app.activity.userinfo import get_client_ip, parse_user_agent, geo_from_headers
from aiogram.exceptions import TelegramBadRequest, TelegramForbiddenError
import hashlib
import secrets
import re
from zoneinfo import ZoneInfo

router = APIRouter(prefix="/auth", tags=["auth"])
pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
USERNAME_RE = re.compile(r"^[a-zA-Z0-9_.-]{3,32}$")

def hash_refresh(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()

def _user_payload(user: User) -> dict:
    return {
        "id": str(user.id),
        "email": user.email,
        "username": user.username,
        "role": user.role,
        "avatar_url": user.avatar_url,
        "onboarded": bool(user.onboarded),
    }

async def _new_session(db: AsyncSession, request: Request, user: User) -> tuple[str, str, Session]:
    """Создаёт access/refresh токены и запись сессии с полными данными об устройстве."""
    access = create_access_token(str(user.id))
    refresh = create_refresh_token(str(user.id))
    ip = getattr(request.state, "client_ip", None) or get_client_ip(request)
    device = parse_user_agent(request.headers.get("User-Agent"))
    geo = getattr(request.state, "geo", None) or geo_from_headers(request.headers)

    session = Session(
        user_id=user.id,
        refresh_token_hash=hash_refresh(refresh),
        device_name=(device.get("device_name") or request.headers.get("User-Agent", ""))[:100],
        user_agent=request.headers.get("User-Agent"),
        ip_address=ip,
        country=geo.get("country"),
        region=geo.get("region"),
        city=geo.get("city"),
        device_type=device.get("device_type"),
        os=device.get("os"),
        browser=device.get("browser"),
        expires_at=datetime.now(timezone.utc) + timedelta(days=30),
    )
    db.add(session)
    await db.flush()
    request.state.session_id = session.id
    return access, refresh, session

@router.post("/register", response_model=TokenResponse)
async def register(data: UserRegister, request: Request, db: AsyncSession = Depends(get_db)):
    # Публичная регистрация отключена: новые пользователи входят через Telegram.
    raise HTTPException(403, "Регистрация отключена. Войдите через Telegram.")
    identifier = data.identifier.lower()
    if not identifier:
        raise HTTPException(400, "Укажите логин или email")
    if len(data.password) < 6:
        raise HTTPException(400, "Пароль должен быть не короче 6 символов")

    is_email = bool(EMAIL_RE.match(identifier))
    email = identifier if is_email else None
    username = None if is_email else identifier

    if not is_email and not USERNAME_RE.match(identifier):
        raise HTTPException(400, "Логин: 3–32 символа, буквы, цифры, точка, дефис или подчёркивание")

    if email:
        existing = await db.execute(select(User).where(func.lower(User.email) == email))
        if existing.scalar_one_or_none():
            raise HTTPException(400, "Этот email уже зарегистрирован")
        # Для email-регистрации тоже создаём удобный логин
        base = re.sub(r"[^a-zA-Z0-9_.-]", "", identifier.split("@")[0])[:24] or "user"
        candidate = base
        for _ in range(20):
            taken = await db.execute(select(User.id).where(func.lower(User.username) == candidate.lower()))
            if not taken.scalar_one_or_none():
                username = candidate
                break
            candidate = f"{base}{secrets.randbelow(9000) + 1000}"
    else:
        existing = await db.execute(select(User).where(func.lower(User.username) == username))
        if existing.scalar_one_or_none():
            raise HTTPException(400, "Этот логин уже занят")

    user = User(email=email, username=username, password_hash=pwd_context.hash(data.password))
    db.add(user)
    await db.flush()

    access, refresh, _ = await _new_session(db, request, user)

    request.state.user_id = user.id
    await log_action(request, db, "USER_REGISTER", entity_type="user", entity_id=str(user.id))
    await db.commit()

    return TokenResponse(
        access_token=access, 
        refresh_token=refresh, 
        user=_user_payload(user)
    )

@router.post("/login", response_model=TokenResponse)
async def login(data: UserLogin, request: Request, db: AsyncSession = Depends(get_db)):
    identifier = data.identifier.lower()
    if not identifier:
        raise HTTPException(401, "Неверный логин или пароль")

    result = await db.execute(
        select(User).where(
            or_(
                func.lower(User.email) == identifier,
                func.lower(User.username) == identifier,
            )
        )
    )
    user = result.scalar_one_or_none()
    if not user or not pwd_context.verify(data.password, user.password_hash):
        raise HTTPException(401, "Неверный логин или пароль")

    access, refresh, _ = await _new_session(db, request, user)

    request.state.user_id = user.id
    await log_action(request, db, "USER_LOGIN", entity_type="user", entity_id=str(user.id))
    await db.commit()

    return TokenResponse(
        access_token=access, 
        refresh_token=refresh, 
        user=_user_payload(user)
    )

@router.post("/refresh")
async def refresh_token(data: RefreshRequest, request: Request, db: AsyncSession = Depends(get_db)):
    payload = decode_refresh(data.refresh_token)
    if not payload:
        raise HTTPException(401, "Invalid refresh token")

    token_hash = hash_refresh(data.refresh_token)
    result = await db.execute(
        select(Session)
        .where(Session.refresh_token_hash == token_hash, Session.revoked_at.is_(None))
        .order_by(Session.created_at.desc())
        .limit(1)
    )
    session = result.scalars().first()

    now = datetime.now(timezone.utc)
    expires_at = session.expires_at if session else None
    if expires_at is not None and expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    if not session or expires_at < now:
        if session:
            session.revoked_at = now
            await db.commit()
        raise HTTPException(401, "Сессия истекла, войдите снова")

    # Refresh-токен НЕ ротируется: это убирает гонки при нескольких вкладках
    # и внезапные разлогины при переходах между страницами.
    session.last_active_at = now
    session.expires_at = now + timedelta(days=30)
    request.state.user_id = session.user_id
    request.state.session_id = session.id
    if session.impersonator_id:
        request.state.impersonator_id = session.impersonator_id

    await log_action(request, db, "TOKEN_REFRESH", entity_type="session", entity_id=str(session.id))
    await db.commit()

    access = create_access_token(
        str(session.user_id),
        impersonator_id=str(session.impersonator_id) if session.impersonator_id else None,
    )
    return {"access_token": access, "refresh_token": data.refresh_token}

TG_AUTH_TTL_MINUTES = 10


@router.get("/telegram/config")
async def telegram_config():
    username = await get_bot_username()
    return {
        "enabled": bool(bot and username),
        "bot_username": username,
    }


@router.post("/telegram/start")
async def telegram_start(request: Request, db: AsyncSession = Depends(get_db)):
    if not bot:
        raise HTTPException(503, "Telegram-бот не настроен на сервере")
    username = await get_bot_username()
    if not username:
        raise HTTPException(503, "Не удалось получить имя Telegram-бота")
    token = secrets.token_urlsafe(32)
    db.add(
        TelegramAuthToken(
            token=token,
            status="pending",
            expires_at=datetime.now(timezone.utc) + timedelta(minutes=TG_AUTH_TTL_MINUTES),
        )
    )
    await db.commit()
    return {
        "token": token,
        "bot_username": username,
        "deep_link": f"https://t.me/{username}?start=login_{token}",
        "expires_in": TG_AUTH_TTL_MINUTES * 60,
    }


@router.get("/telegram/status")
async def telegram_status(token: str, request: Request, db: AsyncSession = Depends(get_db)):
    if not token:
        raise HTTPException(400, "Не указан токен")
    res = await db.execute(select(TelegramAuthToken).where(TelegramAuthToken.token == token))
    auth = res.scalar_one_or_none()
    if not auth:
        raise HTTPException(404, "Ссылка для входа недействительна")
    now = datetime.now(timezone.utc)
    expires = auth.expires_at
    if expires is not None and expires.tzinfo is None:
        expires = expires.replace(tzinfo=timezone.utc)

    if auth.status == "pending" and expires is not None and expires < now:
        auth.status = "expired"
        await db.commit()

    if auth.status == "pending":
        return {"status": "pending"}
    if auth.status == "expired":
        return {"status": "expired"}
    if auth.status == "consumed":
        raise HTTPException(409, "Ссылка для входа уже использована. Запросите новую.")

    if auth.status != "confirmed" or not auth.user_id:
        return {"status": "pending"}

    user_res = await db.execute(select(User).where(User.id == auth.user_id))
    user = user_res.scalar_one_or_none()
    if not user:
        raise HTTPException(404, "Пользователь не найден")

    # Одноразовость: токен входа больше не принимаем.
    auth.status = "consumed"
    access, refresh, session = await _new_session(db, request, user)
    request.state.user_id = user.id
    await log_action(request, db, "USER_LOGIN_TELEGRAM", entity_type="user", entity_id=str(user.id))
    await db.commit()

    payload = _user_payload(user)
    payload.update({
        "telegram_id": user.telegram_id,
        "notification_offset": user.notification_offset,
        "share_token": user.share_token,
        "timezone": user.timezone,
        "streak_days": user.streak_days,
        "exam_dates": user.exam_dates or {},
        "weekly_template": user.weekly_template or [],
        "onboarded": bool(user.onboarded),
    })
    return {
        "status": "confirmed",
        "access_token": access,
        "refresh_token": refresh,
        "user": payload,
    }


@router.get("/me")
async def me(current: User = Depends(get_current_user)):
    return {
        "id": str(current.id),
        "email": current.email,
        "username": current.username,
        "role": current.role,
        "telegram_id": current.telegram_id,
        "notification_offset": current.notification_offset,
        "share_token": current.share_token,
        "timezone": current.timezone,
        "streak_days": current.streak_days,
        "avatar_url": current.avatar_url,
        "onboarded": bool(current.onboarded),
        "exam_dates": current.exam_dates or {},
        "weekly_template": current.weekly_template or [], # <--- ВОЗВРАЩАЕМ ШАБЛОН
    }

@router.patch("/me")
async def update_me(data: UserUpdate, request: Request, current: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    before = {
        "notification_offset": current.notification_offset,
        "timezone": current.timezone,
        "exam_dates": current.exam_dates,
        "weekly_template": current.weekly_template,
    }
    if data.notification_offset is not None:
        current.notification_offset = data.notification_offset
    if data.timezone is not None:
        current.timezone = data.timezone
    if data.exam_dates is not None:
        current.exam_dates = data.exam_dates
    if data.weekly_template is not None:
        current.weekly_template = data.weekly_template # <--- СОХРАНЯЕМ ШАБЛОН
        
    await log_action(
        request, db, "SETTINGS_UPDATE",
        entity_type="user", entity_id=str(current.id),
        before_state=before,
        after_state={"notification_offset": current.notification_offset, "timezone": current.timezone},
    )
    await db.commit()
    return {"ok": True}

@router.post("/logout")
async def logout(data: RefreshRequest, request: Request, current: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    if data.refresh_token:
        token_hash = hash_refresh(data.refresh_token)
        result = await db.execute(
            select(Session)
            .where(
                Session.refresh_token_hash == token_hash,
                Session.user_id == current.id,
                Session.revoked_at.is_(None),
            )
            .order_by(Session.created_at.desc())
            .limit(1)
        )
        session = result.scalars().first()
        if session:
            session.revoked_at = datetime.now(timezone.utc)
            request.state.session_id = session.id
    await log_action(request, db, "USER_LOGOUT", entity_type="user", entity_id=str(current.id))
    await db.commit()
    return {"ok": True}

@router.post("/change-password")
async def change_password(data: PasswordChange, request: Request, current: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    if not pwd_context.verify(data.old_password, current.password_hash):
        raise HTTPException(400, "Неверный старый пароль")
    if len(data.new_password) < 6:
        raise HTTPException(400, "Новый пароль слишком короткий")
    
    current.password_hash = pwd_context.hash(data.new_password)
    await log_action(request, db, "PASSWORD_CHANGE", entity_type="user", entity_id=str(current.id))
    await db.commit()
    return {"ok": True}

@router.post("/unlink-telegram")
async def unlink_telegram(request: Request, current: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    old_id = current.telegram_id
    current.telegram_id = None
    await log_action(request, db, "TELEGRAM_UNLINK", before_state={"telegram_id": old_id})
    await db.commit()
    return {"ok": True}

@router.post("/link-telegram")
async def link_telegram(data: TelegramLinkRequest, request: Request, current: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(TelegramLinkCode).where(TelegramLinkCode.code == data.code))
    link_code = result.scalar_one_or_none()
    
    if not link_code:
        raise HTTPException(400, "Неверный или устаревший код")
    
    user_res = await db.execute(select(User).where(User.telegram_id == link_code.telegram_id))
    if user_res.scalar_one_or_none():
        raise HTTPException(400, "Этот Telegram уже привязан к другому аккаунту")

    current.telegram_id = link_code.telegram_id
    await db.delete(link_code)
    await log_action(request, db, "TELEGRAM_LINK")
    await db.commit()
    return {"ok": True, "telegram_id": current.telegram_id}

@router.post("/test-telegram")
async def test_telegram(request: Request, current: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    await log_action(request, db, "TELEGRAM_TEST", entity_type="user", entity_id=str(current.id))
    await db.commit()
    if not current.telegram_id:
        raise HTTPException(400, "Telegram не привязан")
    try:
        if bot:
            try:
                await bot.get_chat(chat_id=current.telegram_id)
            except (TelegramBadRequest, TelegramForbiddenError) as e:
                if "chat not found" in str(e).lower():
                    raise HTTPException(400, "Бот не может написать вам первым. Найдите бота в Telegram и нажмите 'Запустить' (/start).")
                else:
                    raise HTTPException(500, f"Ошибка проверки чата: {str(e)}")
            
            await send_notification(current.telegram_id, "🔔 Это тестовое уведомление от ЕГЭ-Планера! Всё работает отлично.")
        else:
            raise HTTPException(500, "Бот не инициализирован.")
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(500, f"Ошибка отправки: {str(e)}")
    return {"ok": True}

@router.post("/share-token")
async def generate_share_token(request: Request, current: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    if not current.share_token:
        current.share_token = secrets.token_urlsafe(16)
        await log_action(request, db, "SHARE_TOKEN_CREATE", entity_type="user", entity_id=str(current.id))
        await db.commit()
    return {"token": current.share_token}


@router.delete("/share-token")
async def delete_share_token(request: Request, current: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Удалить публичную ссылку «Поделиться успехами»."""
    old = current.share_token
    current.share_token = None
    await log_action(
        request, db, "SHARE_TOKEN_DELETE",
        entity_type="user", entity_id=str(current.id),
        before_state={"share_token": old},
    )
    await db.commit()
    return {"ok": True}


@router.post("/onboarding/complete")
async def complete_onboarding(
    data: OnboardingComplete,
    request: Request,
    current: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Первый вход: сохраняем часовой пояс и предметы, закрываем инструкцию."""
    timezone = (data.timezone or "Europe/Moscow").strip()
    try:
        ZoneInfo(timezone)
    except Exception:
        raise HTTPException(400, "Неизвестный часовой пояс")

    existing_res = await db.execute(select(Subject.name).where(Subject.user_id == current.id))
    existing_names = {str(name).strip().lower() for name in existing_res.scalars().all()}

    created = []
    for item in data.subjects:
        name = (item.name or "").strip()[:64]
        if not name or name.lower() in existing_names:
            continue
        color = item.color if re.fullmatch(r"#[0-9a-fA-F]{6}", item.color or "") else "#6B7280"
        db.add(Subject(user_id=current.id, name=name, color=color))
        existing_names.add(name.lower())
        created.append(name)

    before = {"timezone": current.timezone, "onboarded": bool(current.onboarded)}
    current.timezone = timezone
    if data.exam_dates is not None:
        current.exam_dates = data.exam_dates
    current.onboarded = True

    await log_action(
        request, db, "ONBOARDING_COMPLETE",
        entity_type="user", entity_id=str(current.id),
        before_state=before,
        after_state={"timezone": timezone, "subjects": created, "onboarded": True},
    )
    await db.commit()
    return {
        "ok": True,
        "onboarded": True,
        "timezone": current.timezone,
        "subjects": created,
    }

@router.post("/push-subscribe")
async def subscribe_push(data: PushSubscriptionCreate, request: Request, current: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    res = await db.execute(select(PushSubscription).where(PushSubscription.endpoint == data.endpoint))
    sub = res.scalar_one_or_none()
    if not sub:
        db.add(PushSubscription(user_id=current.id, endpoint=data.endpoint, p256dh=data.keys.p256dh, auth=data.keys.auth))
    else:
        sub.user_id = current.id
        sub.p256dh = data.keys.p256dh
        sub.auth = data.keys.auth
    await log_action(request, db, "PUSH_SUBSCRIBE", entity_type="user", entity_id=str(current.id))
    await db.commit()
    return {"ok": True}

@router.post("/test-push")
async def test_push(request: Request, current: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    from app.config import settings
    await log_action(request, db, "PUSH_TEST", entity_type="user", entity_id=str(current.id))
    await db.commit()
    if not settings.vapid_private_key:
        raise HTTPException(500, "VAPID-ключи не настроены на сервере.")
    
    try:
        from pywebpush import webpush, WebPushException
        import json
        
        res = await db.execute(select(PushSubscription).where(PushSubscription.user_id == current.id))
        subs = res.scalars().all()
        
        if not subs:
            raise HTTPException(400, "Нет активных подписок. Разрешите уведомления в настройках.")
        
        sent = 0
        for sub in subs:
            try:
                webpush(
                    subscription_info={"endpoint": sub.endpoint, "keys": {"p256dh": sub.p256dh, "auth": sub.auth}},
                    data=json.dumps({"title": "ЕГЭ-Планер", "body": "Тестовое уведомление! Работает ✅"}),
                    vapid_private_key=settings.vapid_private_key,
                    vapid_claims={"sub": settings.vapid_subject}
                )
                sent += 1
            except WebPushException as e:
                # Удаляем мертвые токены
                if e.response and e.response.status_code in [401, 403, 404, 410]:
                    await db.delete(sub)
            except Exception:
                pass
        
        await db.commit()
        
        if sent == 0:
            raise HTTPException(400, "Не удалось отправить на устройства (токены устарели). Попробуйте переподключить Push.")
            
        return {"ok": True, "sent": sent}
    except ImportError:
        raise HTTPException(500, "pywebpush не установлен")
