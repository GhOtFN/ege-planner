import random
import re
import secrets
from datetime import datetime, timezone, timedelta
from zoneinfo import ZoneInfo
from aiogram import Bot, Dispatcher, Router, F, BaseMiddleware
from aiogram.filters import CommandStart
from aiogram.types import Message, CallbackQuery, InlineKeyboardMarkup, InlineKeyboardButton, TelegramObject
from sqlalchemy import select, func
from passlib.context import CryptContext
from app.config import settings
from app.db import async_session
from app.models import User, TelegramLinkCode, TelegramAuthToken, Subject, Task, BotMessage

router = Router()
bot = Bot(token=settings.telegram_bot_token) if settings.telegram_bot_token else None
dp = Dispatcher()
dp.include_router(router)

_pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")
_bot_username_cache: str | None = (settings.telegram_bot_username or "").strip().lstrip("@") or None


async def get_bot_username() -> str | None:
    """Username бота для deep-link входа. Кэшируется после первого getMe()."""
    global _bot_username_cache
    if _bot_username_cache:
        return _bot_username_cache
    if not bot:
        return None
    try:
        me = await bot.get_me()
        if me.username:
            _bot_username_cache = me.username
        return _bot_username_cache
    except Exception:
        return None


def _make_tg_username(telegram_id: int, tg_username: str | None) -> str:
    base = re.sub(r"[^a-zA-Z0-9_.-]", "", tg_username or "")[:24].lower()
    if len(base) < 3:
        base = f"tg{telegram_id}"
    return base[:32]


async def _unique_username(db, base: str) -> str:
    candidate = base
    for _ in range(30):
        taken = await db.execute(select(User.id).where(func.lower(User.username) == candidate.lower()))
        if not taken.scalar_one_or_none():
            return candidate
        candidate = f"{base[:24]}{random.randint(1000, 9999)}"
    return f"{base[:20]}{secrets.token_hex(3)}"


async def confirm_telegram_login(token: str, telegram_id: int, tg_username: str | None) -> tuple[bool, str]:
    """Подтверждает вход из браузера: привязывает Telegram и создаёт аккаунт при необходимости."""
    async with async_session() as db:
        res = await db.execute(select(TelegramAuthToken).where(TelegramAuthToken.token == token))
        auth = res.scalar_one_or_none()
        now = datetime.now(timezone.utc)
        if not auth:
            return False, "Ссылка для входа недействительна. Откройте сайт и попробуйте снова."
        expires = auth.expires_at
        if expires is not None and expires.tzinfo is None:
            expires = expires.replace(tzinfo=timezone.utc)
        if auth.status != "pending" or (expires is not None and expires < now):
            return False, "Ссылка для входа устарела. Откройте сайт и запросите новую."

        user_res = await db.execute(select(User).where(User.telegram_id == telegram_id))
        user = user_res.scalar_one_or_none()
        if not user:
            username = await _unique_username(db, _make_tg_username(telegram_id, tg_username))
            user = User(
                telegram_id=telegram_id,
                username=username,
                email=None,
                password_hash=_pwd_context.hash(secrets.token_urlsafe(32)),
                role="user",
            )
            db.add(user)
            await db.flush()
            name = username
        else:
            if not user.username:
                user.username = await _unique_username(db, _make_tg_username(telegram_id, tg_username))
            name = user.username or user.email or "друг"

        auth.telegram_id = telegram_id
        auth.user_id = user.id
        auth.status = "confirmed"
        auth.confirmed_at = now
        await db.commit()
        return True, f"✅ Вход подтверждён, {name}!\nВернитесь на сайт — вход выполнится автоматически."

WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"]

# ==========================================
# MIDDLEWARE ДЛЯ ЛОГИРОВАНИЯ (Для админки)
# ==========================================
class LogMiddleware(BaseMiddleware):
    async def __call__(self, handler, event: TelegramObject, data: dict):
        text = ""
        tg_id = None
        
        # Перехватываем текст сообщения или данные кнопки
        if isinstance(event, Message):
            tg_id = event.from_user.id
            text = event.text or "[Медиа/Файл]"
        elif isinstance(event, CallbackQuery):
            tg_id = event.from_user.id
            text = f"[Нажата кнопка] {event.data}"
            
        if text and tg_id:
            async with async_session() as db:
                res = await db.execute(select(User).where(User.telegram_id == tg_id))
                u = res.scalar_one_or_none()
                if u:
                    db.add(BotMessage(user_id=u.id, telegram_id=tg_id, direction="in", text=text))
                    await db.commit()
                    
        return await handler(event, data)

# Подключаем логгер ко всем событиям
dp.message.middleware(LogMiddleware())
dp.callback_query.middleware(LogMiddleware())


# ==========================================
# ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ
# ==========================================
def main_menu():
    return InlineKeyboardMarkup(inline_keyboard=[
        [InlineKeyboardButton(text="➕ Создать занятие", callback_data="create_start")],
        [InlineKeyboardButton(text="📅 Расписание", callback_data="schedule_start")],
        [InlineKeyboardButton(text="📊 Статистика", callback_data="stats_menu")],
    ])

def back_btn():
    return InlineKeyboardMarkup(inline_keyboard=[[InlineKeyboardButton(text="⬅️ В меню", callback_data="menu_main")]])

def get_user_tz(user: User):
    try:
        return ZoneInfo(user.timezone or "Europe/Moscow")
    except Exception:
        return ZoneInfo("Europe/Moscow")

async def send_notification(telegram_id: int, text: str):
    """Отправляет сообщение и логирует его в базу для админки"""
    if not bot: return
    try:
        await bot.send_message(telegram_id, text)
        async with async_session() as db:
            res = await db.execute(select(User).where(User.telegram_id == telegram_id))
            u = res.scalar_one_or_none()
            if u:
                db.add(BotMessage(user_id=u.id, telegram_id=telegram_id, direction="out", text=text))
                await db.commit()
    except Exception:
        pass


# ==========================================
# СТАРТ И ГЛАВНОЕ МЕНЮ
# ==========================================
@router.message(CommandStart())
async def cmd_start(message: Message):
    # Вход через Telegram: deep-link https://t.me/<bot>?start=login_<token>
    text = message.text or ""
    parts = text.split(maxsplit=1)
    payload = parts[1].strip() if len(parts) > 1 else ""
    if payload.startswith("login_"):
        ok, reply = await confirm_telegram_login(
            payload[len("login_"):],
            message.from_user.id,
            message.from_user.username,
        )
        await message.answer(reply)
        return

    async with async_session() as db:
        res = await db.execute(select(User).where(User.telegram_id == message.from_user.id))
        user = res.scalar_one_or_none()
        
        if user:
            name = user.username or user.email or "друг"
            await message.answer(f"👋 Привет, {name}!\nВыбери действие:", reply_markup=main_menu())
            return
            
        # Если не привязан - генерируем код
        code = str(random.randint(100000, 999999))
        db.add(TelegramLinkCode(code=code, telegram_id=message.from_user.id))
        await db.commit()
        await message.answer(f"👋 Привет! Твой код для привязки:\n\n<b>{code}</b>\n\nВведи его в настройках на сайте.", parse_mode="HTML")

@router.callback_query(F.data == "menu_main")
async def back_to_menu(callback: CallbackQuery):
    await callback.message.edit_text("Главное меню:", reply_markup=main_menu())


# ==========================================
# 1. СОЗДАНИЕ ЗАНЯТИЯ
# ==========================================
@router.callback_query(F.data == "create_start")
async def create_start(callback: CallbackQuery):
    async with async_session() as db:
        res = await db.execute(select(User).where(User.telegram_id == callback.from_user.id))
        user = res.scalar_one_or_none()
        if not user: return await callback.answer("Напиши /start")
        
        subs = await db.execute(select(Subject).where(Subject.user_id == user.id))
        subjects = subs.scalars().all()
        if not subjects: return await callback.answer("Сначала добавь предметы на сайте!", show_alert=True)
        
        kb = InlineKeyboardMarkup(inline_keyboard=[[InlineKeyboardButton(text=s.name, callback_data=f"csub_{s.id}")] for s in subjects] + [[InlineKeyboardButton(text="⬅️ Назад", callback_data="menu_main")]])
        await callback.message.edit_text("Выбери предмет:", reply_markup=kb)

@router.callback_query(F.data.startswith("csub_"))
async def create_subject(callback: CallbackQuery):
    sub_id = callback.data.split("_")[1]
    async with async_session() as db:
        res = await db.execute(select(User).where(User.telegram_id == callback.from_user.id))
        user = res.scalar_one()
    tz = get_user_tz(user)
    now_local = datetime.now(tz)
    kb = []
    # Показываем 7 дней начиная с сегодня
    for i in range(7):
        d = now_local + timedelta(days=i)
        kb.append([InlineKeyboardButton(text=f"{WEEKDAYS[d.weekday()]}, {d.strftime('%d.%m')}", callback_data=f"cday_{i}_{sub_id}")])
    kb.append([InlineKeyboardButton(text="⬅️ Назад", callback_data="create_start")])
    await callback.message.edit_text("Выбери день (на неделю вперёд):", reply_markup=InlineKeyboardMarkup(inline_keyboard=kb))

@router.callback_query(F.data.startswith("cday_"))
async def create_day(callback: CallbackQuery):
    _, days, sub_id = callback.data.split("_")
    kb = []
    hours = list(range(6, 24)) # с 6 утра до 23 вечера
    for i in range(0, len(hours), 4):
        row = [InlineKeyboardButton(text=f"{h:02d}:00", callback_data=f"chour_{days}_{sub_id}_{h}") for h in hours[i:i+4]]
        kb.append(row)
    kb.append([InlineKeyboardButton(text="⬅️ Назад", callback_data=f"csub_{sub_id}")])
    await callback.message.edit_text("Выбери время начала:", reply_markup=InlineKeyboardMarkup(inline_keyboard=kb))

@router.callback_query(F.data.startswith("chour_"))
async def create_hour(callback: CallbackQuery):
    _, days, sub_id, hour = callback.data.split("_")
    kb = [[InlineKeyboardButton(text=f"{d} ч", callback_data=f"cdur_{days}_{sub_id}_{hour}_{d}")] for d in range(1, 6)]
    kb.append([InlineKeyboardButton(text="⬅️ Назад", callback_data=f"cday_{days}_{sub_id}")])
    await callback.message.edit_text("Выбери длительность:", reply_markup=InlineKeyboardMarkup(inline_keyboard=kb))

@router.callback_query(F.data.startswith("cdur_"))
async def create_duration(callback: CallbackQuery):
    _, days, sub_id, hour, dur = callback.data.split("_")
    async with async_session() as db:
        res = await db.execute(select(User).where(User.telegram_id == callback.from_user.id))
        user = res.scalar_one()
        tz = get_user_tz(user)
        now_local = datetime.now(tz)
        
        # Собираем локальное время и переводим в UTC для сохранения
        target_local = (now_local + timedelta(days=int(days))).replace(hour=int(hour), minute=0, second=0, microsecond=0)
        dt_utc = target_local.astimezone(timezone.utc)
        
        db.add(Task(user_id=user.id, title="Занятие", start_at=dt_utc, duration_min=int(dur)*60, subject_id=sub_id))
        await db.commit()
        
    await callback.message.edit_text(f"✅ Создано: {target_local.strftime('%d.%m %H:%M')} ({dur} ч)", reply_markup=back_btn())


# ==========================================
# 2. РАСПИСАНИЕ
# ==========================================
@router.callback_query(F.data == "schedule_start")
async def schedule_start(callback: CallbackQuery):
    async with async_session() as db:
        res = await db.execute(select(User).where(User.telegram_id == callback.from_user.id))
        user = res.scalar_one_or_none()
        if not user: return await callback.answer("Напиши /start")
        
    tz = get_user_tz(user)
    now_local = datetime.now(tz)
    kb = []
    for i in range(7):
        d = now_local + timedelta(days=i)
        kb.append([InlineKeyboardButton(text=f"{WEEKDAYS[d.weekday()]}, {d.strftime('%d.%m')}", callback_data=f"view_{i}")])
    kb.append([InlineKeyboardButton(text="⬅️ Назад", callback_data="menu_main")])
    await callback.message.edit_text("Выбери день:", reply_markup=InlineKeyboardMarkup(inline_keyboard=kb))

@router.callback_query(F.data.startswith("view_"))
async def view_day(callback: CallbackQuery):
    days = int(callback.data.split("_")[1])
    async with async_session() as db:
        res = await db.execute(select(User).where(User.telegram_id == callback.from_user.id))
        user = res.scalar_one()
        tz = get_user_tz(user)
        now_local = datetime.now(tz)
        
        target_day = (now_local + timedelta(days=days)).replace(hour=0, minute=0, second=0, microsecond=0)
        start_utc = target_day.astimezone(timezone.utc)
        end_utc = (target_day + timedelta(days=1)).astimezone(timezone.utc)
        
        tasks_res = await db.execute(
            select(Task, Subject.name).join(Subject, Task.subject_id == Subject.id, isouter=True)
            .where(Task.user_id == user.id, Task.start_at >= start_utc, Task.start_at < end_utc)
            .order_by(Task.start_at)
        )
        rows = tasks_res.all()
    
    text = f"📅 <b>{target_day.strftime('%d.%m.%Y')}</b>\n\n"
    buttons = []
    if not rows: 
        text += "На этот день занятий нет."
        
    for t, sub_name in rows:
        local_dt = t.start_at.astimezone(tz)
        status = "✅" if t.status == "done" else "⏳"
        text += f"{status} {local_dt.strftime('%H:%M')} — {sub_name or 'Без предмета'} ({t.duration_min} мин)\n"
        
        # Кнопки управления задачей
        row_btns = []
        if t.status != "done":
            row_btns.append(InlineKeyboardButton(text=f"✅ Выполнено", callback_data=f"markdone_{t.id}_{days}"))
        row_btns.append(InlineKeyboardButton(text=f"🗑 Удалить", callback_data=f"del_{t.id}_{days}"))
        buttons.append(row_btns)
        
    buttons.append([InlineKeyboardButton(text="⬅️ Назад", callback_data="schedule_start")])
    await callback.message.edit_text(text, parse_mode="HTML", reply_markup=InlineKeyboardMarkup(inline_keyboard=buttons))

@router.callback_query(F.data.startswith("markdone_"))
async def mark_done(callback: CallbackQuery):
    _, task_id, days = callback.data.split("_")
    async with async_session() as db:
        task = await db.get(Task, task_id)
        if task:
            task.status = "done"
            await db.commit()
    await callback.answer("✅ Отмечено!")
    callback.data = f"view_{days}"
    await view_day(callback)

@router.callback_query(F.data.startswith("del_"))
async def delete_task(callback: CallbackQuery):
    _, task_id, days = callback.data.split("_")
    async with async_session() as db:
        task = await db.get(Task, task_id)
        if task:
            await db.delete(task)
            await db.commit()
    await callback.answer("🗑 Удалено!")
    callback.data = f"view_{days}"
    await view_day(callback)


# ==========================================
# 3. СТАТИСТИКА
# ==========================================
@router.callback_query(F.data == "stats_menu")
async def stats_menu(callback: CallbackQuery):
    kb = InlineKeyboardMarkup(inline_keyboard=[
        [InlineKeyboardButton(text="За день", callback_data="stats_day")],
        [InlineKeyboardButton(text="За неделю", callback_data="stats_week")],
        [InlineKeyboardButton(text="За месяц", callback_data="stats_month")],
        [InlineKeyboardButton(text="⬅️ Назад", callback_data="menu_main")],
    ])
    await callback.message.edit_text("Выбери период:", reply_markup=kb)

async def build_stats_text(user, period):
    async with async_session() as db:
        query = select(Subject.name, func.sum(Task.duration_min).label("total"))
        if period == "day": 
            query = query.where(Task.start_at >= func.now() - func.make_interval(0, 0, 0, 1))
        elif period == "week": 
            query = query.where(Task.start_at >= func.now() - func.make_interval(0, 0, 0, 7))
        else: 
            query = query.where(Task.start_at >= func.now() - func.make_interval(0, 1))
        
        query = query.join(Task, Task.subject_id == Subject.id).where(Task.user_id == user.id, Task.status == "done").group_by(Subject.id)
        res = await db.execute(query)
        rows = res.all()
        
        if not rows: 
            return "Нет выполненных задач за этот период."
            
        total = sum(r.total for r in rows) / 60
        text = f"📊 <b>Статистика</b>\n\nВсего: <b>{round(total, 1)} ч</b>\n\n"
        for r in rows: 
            text += f"• {r.name}: {round(r.total/60, 1)} ч\n"
        return text

@router.callback_query(F.data.in_({"stats_day", "stats_week", "stats_month"}))
async def show_stats(callback: CallbackQuery):
    period = callback.data.split("_")[1]
    async with async_session() as db:
        res = await db.execute(select(User).where(User.telegram_id == callback.from_user.id))
        user = res.scalar_one()
    text = await build_stats_text(user, period)
    kb = InlineKeyboardMarkup(inline_keyboard=[[InlineKeyboardButton(text="⬅️ Назад", callback_data="stats_menu")]])
    await callback.message.edit_text(text, parse_mode="HTML", reply_markup=kb)


# ==========================================
# 4. УМНЫЕ НАПОМИНАНИЯ (Фоновая функция)
# ==========================================
async def send_smart_reminders():
    async with async_session() as db:
        users = await db.execute(select(User))
        for user in users.scalars().all():
            if not user.telegram_id: continue
            
            # Ищем предметы, по которым не было выполнений > 5 дней
            subs = await db.execute(select(Subject).where(Subject.user_id == user.id))
            for sub in subs.scalars().all():
                last_done = await db.execute(
                    select(func.max(Task.start_at)).where(
                        Task.user_id == user.id, 
                        Task.subject_id == sub.id, 
                        Task.status == "done"
                    )
                )
                last_date = last_done.scalar()
                
                if not last_date or (datetime.now(timezone.utc) - last_date).days >= 5:
                    kb = InlineKeyboardMarkup(inline_keyboard=[
                        [InlineKeyboardButton(text="Запланировать на завтра", callback_data=f"remind_{sub.id}")]
                    ])
                    msg = f"😴 Ты не занимался предметом <b>{sub.name}</b> уже более 5 дней. Пора наверстать!"
                    
                    # Отправляем через логгер
                    await send_notification(user.telegram_id, msg)
                    # Для отправки с кнопками нужно чуть иначе, поэтому используем bot напрямую
                    if bot:
                        try:
                            await bot.send_message(user.telegram_id, msg, parse_mode="HTML", reply_markup=kb)
                        except Exception: pass

@router.callback_query(F.data.startswith("remind_"))
async def handle_remind(callback: CallbackQuery):
    sub_id = callback.data.replace("remind_", "")
    async with async_session() as db:
        res = await db.execute(select(User).where(User.telegram_id == callback.from_user.id))
        user = res.scalar_one()
        tz = get_user_tz(user)
        
        target_local = (datetime.now(tz) + timedelta(days=1)).replace(hour=18, minute=0, second=0, microsecond=0)
        dt_utc = target_local.astimezone(timezone.utc)
        
        db.add(Task(user_id=user.id, title="Занятие", start_at=dt_utc, duration_min=60, subject_id=sub_id))
        await db.commit()
    
    await callback.message.edit_text("✅ Отлично! Занятие добавлено на завтра на 18:00.")
