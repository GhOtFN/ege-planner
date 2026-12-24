import asyncio
import os
import time
from contextlib import asynccontextmanager
from uuid import UUID
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from pathlib import Path
from sqlalchemy import text, select
from app.config import settings, APP_START_TIME
from app.db import engine, async_session
from app.models import Base, User, RequestLog
from app.auth.jwt import decode_access
from app.activity.userinfo import (
    get_client_ip, parse_user_agent, geo_from_headers, resolve_geo,
)

# Импорт всех роутеров
from app.auth.router import router as auth_router
from app.tasks.router import router as tasks_router
from app.sessions.router import router as sessions_router
from app.activity.router import router as activity_router
from app.admin.router import router as admin_router
from app.diagnostics.router import router as diagnostics_router
from app.subjects.router import router as subjects_router
from app.public.router import router as public_router # <--- ВАЖНО: Для публичной статистики
from app.chat.router import router as chat_router
from app.boards.router import router as boards_router

from app.scheduler import scheduler
from app.bot.bot import bot, dp
from passlib.context import CryptContext

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")

# Миграции для уже существующих баз (create_all не меняет старые таблицы).
MIGRATIONS = [
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS username VARCHAR",
    "ALTER TABLE users ALTER COLUMN email DROP NOT NULL",
    "CREATE UNIQUE INDEX IF NOT EXISTS ix_users_username ON users (username)",
    "CREATE INDEX IF NOT EXISTS ix_subjects_user_id ON subjects (user_id)",
    "CREATE INDEX IF NOT EXISTS ix_tasks_user_start_at ON tasks (user_id, start_at)",
    "CREATE INDEX IF NOT EXISTS ix_tasks_user_status ON tasks (user_id, status)",
    "CREATE INDEX IF NOT EXISTS ix_sessions_user_revoked ON sessions (user_id, revoked_at)",
    "ALTER TABLE sessions ADD COLUMN IF NOT EXISTS country VARCHAR",
    "ALTER TABLE sessions ADD COLUMN IF NOT EXISTS region VARCHAR",
    "ALTER TABLE sessions ADD COLUMN IF NOT EXISTS city VARCHAR",
    "ALTER TABLE sessions ADD COLUMN IF NOT EXISTS device_type VARCHAR",
    "ALTER TABLE sessions ADD COLUMN IF NOT EXISTS os VARCHAR",
    "ALTER TABLE sessions ADD COLUMN IF NOT EXISTS browser VARCHAR",
    "ALTER TABLE activity_events ADD COLUMN IF NOT EXISTS country VARCHAR",
    "ALTER TABLE activity_events ADD COLUMN IF NOT EXISTS region VARCHAR",
    "ALTER TABLE activity_events ADD COLUMN IF NOT EXISTS city VARCHAR",
    "ALTER TABLE activity_events ADD COLUMN IF NOT EXISTS device_type VARCHAR",
    "ALTER TABLE activity_events ADD COLUMN IF NOT EXISTS device_name VARCHAR",
    "ALTER TABLE activity_events ADD COLUMN IF NOT EXISTS os VARCHAR",
    "ALTER TABLE activity_events ADD COLUMN IF NOT EXISTS browser VARCHAR",
    "ALTER TABLE activity_events ADD COLUMN IF NOT EXISTS method VARCHAR",
    "ALTER TABLE activity_events ADD COLUMN IF NOT EXISTS path VARCHAR",
    "ALTER TABLE activity_events ADD COLUMN IF NOT EXISTS status_code INTEGER",
    "CREATE INDEX IF NOT EXISTS ix_activity_effective_created ON activity_events (effective_user_id, created_at)",
    "CREATE INDEX IF NOT EXISTS ix_activity_created_at ON activity_events (created_at)",
    "CREATE INDEX IF NOT EXISTS ix_request_logs_created_at ON request_logs (created_at)",
    "CREATE INDEX IF NOT EXISTS ix_request_logs_user_created ON request_logs (user_id, created_at)",
    # Защита от повторного уведомления «занятие закончилось».
    "ALTER TABLE tasks ADD COLUMN IF NOT EXISTS end_notified_at TIMESTAMP WITH TIME ZONE",
    # Настройки оформления чатов.
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS chat_settings JSON",
    # Аватарка пользователя (отображается в чатах и списке чатов).
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url VARCHAR",
    # Онбординг новых пользователей.
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS onboarded BOOLEAN DEFAULT TRUE",
    # Удалённые/изменённые сообщения и аватарка группы.
    "ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP WITH TIME ZONE",
    "ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS original_encrypted_content TEXT",
    "ALTER TABLE conversations ADD COLUMN IF NOT EXISTS avatar_url VARCHAR",
]


async def run_migrations():
    for statement in MIGRATIONS:
        try:
            async with engine.begin() as conn:
                await conn.execute(text(statement))
        except Exception as e:
            print(f"--> [MIGRATION SKIP] {statement[:70]}...: {e}")


def _as_uuid(value):
    if not value:
        return None
    try:
        return UUID(str(value))
    except (ValueError, TypeError):
        return None


_log_tasks: set[asyncio.Task] = set()


async def _write_request_log(payload: dict):
    """Пишет запрос в отдельной сессии, чтобы не тормозить ответ пользователю."""
    try:
        geo = await resolve_geo(payload["ip"], payload["headers"])
        async with async_session() as db:
            db.add(RequestLog(
                user_id=_as_uuid(payload["user_id"]),
                actor_id=_as_uuid(payload["actor_id"]),
                method=payload["method"],
                path=payload["path"],
                query=payload["query"],
                status_code=payload["status_code"],
                duration_ms=payload["duration_ms"],
                ip_address=payload["ip"],
                country=geo.get("country"),
                region=geo.get("region"),
                city=geo.get("city"),
                user_agent=payload["user_agent"],
                device_type=payload["device"]["device_type"],
                device_name=payload["device"]["device_name"],
                os=payload["device"]["os"],
                browser=payload["device"]["browser"],
                referer=payload["referer"],
                accept_language=payload["accept_language"],
                is_impersonation=payload["is_impersonation"],
            ))
            await db.commit()
    except Exception as e:
        print("--> [REQUEST LOG ERROR]", e)


@asynccontextmanager
async def lifespan(app: FastAPI):
    print("--> [STARTUP] Connecting to DB...")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        print("--> [STARTUP] DB connected and tables checked.")
        await run_migrations()
        print("--> [STARTUP] Migrations checked.")
    except Exception as e:
        print("--> [STARTUP ERROR] DB connection failed:", str(e))

    if settings.bootstrap_superadmin_email:
        print("--> [STARTUP] Checking superadmin...")
        try:
            async with async_session() as db:
                res = await db.execute(
                    select(User).where(User.email == settings.bootstrap_superadmin_email)
                )
                if not res.scalar_one_or_none():
                    safe_password = settings.bootstrap_superadmin_password[:72]
                    db.add(
                        User(
                            email=settings.bootstrap_superadmin_email,
                            password_hash=pwd_context.hash(safe_password),
                            role="superadmin",
                            onboarded=True,
                        )
                    )
                    await db.commit()
                    print("--> [STARTUP] Superadmin created.")
                else:
                    print("--> [STARTUP] Superadmin already exists.")
        except Exception as e:
            print("--> [STARTUP ERROR] Superadmin creation failed:", str(e))

    # На Vercel (serverless) нет постоянного процесса: планировщик и polling бота
    # там работать не могут и только создают конфликтующие экземпляры.
    # Отключаем фоновые задачи автоматически; при необходимости — вручную через DISABLE_BACKGROUND_TASKS=1.
    serverless = bool(os.getenv("VERCEL")) or os.getenv("DISABLE_BACKGROUND_TASKS", "").lower() in ("1", "true", "yes")

    if serverless:
        print("--> [STARTUP] Serverless mode: scheduler and bot polling disabled.")
    else:
        print("--> [STARTUP] Starting scheduler...")
        if not scheduler.running:
            scheduler.start()

        if bot:
            print("--> [STARTUP] Starting bot polling...")
            asyncio.create_task(dp.start_polling(bot))

    print("--> [STARTUP] Application startup complete! Ready to accept requests.")
    yield
    print("--> [SHUTDOWN] Stopping application...")
    if not serverless:
        if scheduler.running:
            scheduler.shutdown(wait=False)
        if bot:
            await bot.session.close()


app = FastAPI(lifespan=lifespan)

# Файлы из чатов: отдаём через хранилище (БД / диск / S3), чтобы ссылки
# `/uploads/...` работали после рестартов и редеплоев на Render.
from app.storage import load_upload


@app.get("/uploads/{stored_name}")
async def serve_upload(stored_name: str, request: Request):
    if not stored_name or stored_name != Path(stored_name).name or stored_name in (".", ".."):
        raise HTTPException(404, "Файл не найден")
    found = await load_upload(stored_name)
    if not found:
        raise HTTPException(404, "Файл не найден")
    data, mime = found
    total = len(data)
    headers = {
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=31536000, immutable",
    }

    range_header = request.headers.get("range")
    if range_header and range_header.startswith("bytes="):
        spec = range_header[6:].split(",")[0].strip()
        start_s, _, end_s = spec.partition("-")
        try:
            if start_s == "":
                length = int(end_s)
                if length <= 0:
                    raise ValueError
                start = max(0, total - length)
                end = total - 1
            else:
                start = int(start_s)
                end = int(end_s) if end_s else total - 1
                end = min(end, total - 1)
            if start < 0 or start >= total or start > end:
                raise ValueError
        except (ValueError, TypeError):
            return Response(
                status_code=416,
                headers={"Content-Range": f"bytes */{total}", "Accept-Ranges": "bytes"},
            )
        headers["Content-Range"] = f"bytes {start}-{end}/{total}"
        headers["Content-Length"] = str(end - start + 1)
        return Response(
            content=data[start:end + 1],
            status_code=206,
            media_type=mime,
            headers=headers,
        )

    return Response(content=data, media_type=mime, headers=headers)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[settings.frontend_url],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.middleware("http")
async def audit_requests(request: Request, call_next):
    """Логирует абсолютно каждый запрос: IP, гео, устройство, действие, статус, скорость."""
    request.state.client_ip = get_client_ip(request)
    request.state.device = parse_user_agent(request.headers.get("User-Agent"))
    request.state.geo = geo_from_headers(request.headers)

    started = time.perf_counter()
    response = await call_next(request)
    duration_ms = (time.perf_counter() - started) * 1000

    user_id = getattr(request.state, "user_id", None)
    impersonator_id = getattr(request.state, "impersonator_id", None)
    if not user_id:
        auth_header = request.headers.get("Authorization", "")
        if auth_header.lower().startswith("bearer "):
            payload = decode_access(auth_header[7:])
            if payload:
                user_id = payload.get("sub")
                impersonator_id = impersonator_id or payload.get("impersonator_id")

    payload = {
        "user_id": user_id,
        "actor_id": impersonator_id or user_id,
        "method": request.method,
        "path": request.url.path,
        "query": request.url.query or None,
        "status_code": response.status_code,
        "duration_ms": duration_ms,
        "ip": request.state.client_ip,
        "headers": dict(request.headers),
        "user_agent": request.headers.get("User-Agent"),
        "device": request.state.device,
        "referer": request.headers.get("Referer"),
        "accept_language": request.headers.get("Accept-Language"),
        "is_impersonation": bool(impersonator_id),
    }
    task = asyncio.create_task(_write_request_log(payload))
    _log_tasks.add(task)
    task.add_done_callback(_log_tasks.discard)
    return response


# Подключение всех роутеров к приложению
app.include_router(auth_router)
app.include_router(tasks_router)
app.include_router(sessions_router)
app.include_router(activity_router)
app.include_router(admin_router)
app.include_router(diagnostics_router)
app.include_router(subjects_router)
app.include_router(public_router) # <--- ВАЖНО: Подключаем публичную статистику
app.include_router(chat_router)
app.include_router(boards_router)


@app.get("/health")
async def health():
    return {"ok": True}
