from apscheduler.schedulers.asyncio import AsyncIOScheduler
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
from sqlalchemy import select, func
from app.db import async_session
from app.models import Reminder, Task, User, PushSubscription
from app.bot.bot import send_notification, bot
from app.config import settings
from aiogram.types import InlineKeyboardMarkup, InlineKeyboardButton
import json

try:
    from pywebpush import webpush, WebPushException
except ImportError:
    webpush = None

scheduler = AsyncIOScheduler(timezone="UTC")

def get_user_tz(user: User):
    try:
        return ZoneInfo(user.timezone or "Europe/Moscow")
    except Exception:
        return ZoneInfo("Europe/Moscow")

def _as_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)

async def send_push_to_user(user_id, title, body, url: str | None = None):
    if not webpush or not settings.vapid_private_key:
        return
    payload = {"title": title, "body": body}
    if url:
        payload["url"] = url
    async with async_session() as db:
        res = await db.execute(select(PushSubscription).where(PushSubscription.user_id == user_id))
        for sub in res.scalars().all():
            try:
                webpush(
                    subscription_info={"endpoint": sub.endpoint, "keys": {"p256dh": sub.p256dh, "auth": sub.auth}},
                    data=json.dumps(payload),
                    vapid_private_key=settings.vapid_private_key,
                    vapid_claims={"sub": settings.vapid_subject}
                )
            except WebPushException as e:
                if e.response and e.response.status_code in [401, 403, 404, 410]:
                    await db.delete(sub)
            except Exception:
                pass
        await db.commit()

async def check_reminders():
    async with async_session() as db:
        now = datetime.now(timezone.utc)
        
        # 1. НАПОМИНАНИЯ ЗА N МИНУТ ДО НАЧАЛА
        due = await db.execute(
            select(Reminder, Task, User)
            .join(Task, Reminder.task_id == Task.id)
            .join(User, Task.user_id == User.id)
            .where(Reminder.sent_at.is_(None))
            .where(Task.status == "planned")
            .where(Task.start_at >= now)
            .where(Task.start_at <= now + func.make_interval(0, 0, 0, 0, 0, Reminder.offset_min, 0))
        )
        seen: set[tuple] = set()
        for reminder, task, user in due.all():
            key = (task.id, reminder.offset_min)
            # Фиксируем отправку ДО реальной отправки: даже при сбое или
            # перезапуске напоминание не отправится повторно.
            reminder.sent_at = now
            await db.commit()

            if key in seen:
                # Дубликат строки напоминания с тем же интервалом — не отправляем.
                continue
            seen.add(key)

            # Если по этому же напоминанию уже была отправка (старые дубликаты в БД),
            # второе уведомление не шлём.
            already = await db.execute(
                select(Reminder.id)
                .where(
                    Reminder.task_id == task.id,
                    Reminder.offset_min == reminder.offset_min,
                    Reminder.sent_at.is_not(None),
                    Reminder.id != reminder.id,
                )
                .limit(1)
            )
            if already.scalar_one_or_none():
                continue

            try:
                tz = get_user_tz(user)
                start_at = _as_utc(task.start_at) or now
                time_str = start_at.astimezone(tz).strftime('%H:%M')
                msg = f"🔔 Скоро: «{task.title}» в {time_str}"
                if user.telegram_id:
                    await send_notification(user.telegram_id, msg)
                await send_push_to_user(user.id, "Напоминание", f"{task.title} начнётся в {time_str}")
            except Exception as e:
                print("--> [REMINDER ERROR]", e)
            
        # 2. УВЕДОМЛЕНИЕ ПОСЛЕ ОКОНЧАНИЯ (Спрашиваем, выполнено ли)
        # Отправляем ровно один раз: отмечаем end_notified_at до отправки.
        just_ended = await db.execute(
            select(Task, User)
            .join(User, Task.user_id == User.id)
            .where(Task.status == "planned")
            .where(Task.end_notified_at.is_(None))
            .where(Task.start_at + func.make_interval(0, 0, 0, 0, 0, Task.duration_min, 0) <= now)
            .where(Task.start_at + func.make_interval(0, 0, 0, 0, 0, Task.duration_min, 0) >= now - func.make_interval(0, 0, 0, 0, 0, 5, 0))
        )
        
        for task, user in just_ended.all():
            task.end_notified_at = now
            await db.commit()
            try:
                await send_push_to_user(
                    user.id, 
                    "Как успехи?", 
                    f"Занятие «{task.title}» закончилось. Не забудьте отметить его выполненным в планере!"
                )
                if user.telegram_id and bot:
                    kb = InlineKeyboardMarkup(inline_keyboard=[[InlineKeyboardButton(text="✅ Выполнено", callback_data=f"markdone_{task.id}_0")]])
                    try:
                        await bot.send_message(
                            user.telegram_id,
                            f"Занятие «{task.title}» закончилось. Отметить?",
                            reply_markup=kb,
                        )
                    except Exception:
                        pass
            except Exception as e:
                print("--> [END NOTIFY ERROR]", e)

scheduler.add_job(
    check_reminders,
    "interval",
    minutes=1,
    id="check_reminders",
    max_instances=1,
    coalesce=True,
    misfire_grace_time=30,
    replace_existing=True,
)
