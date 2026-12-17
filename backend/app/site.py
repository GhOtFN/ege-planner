"""Глобальные переключатели кнопок интерфейса (только суперадмин)."""
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.models import SiteSetting

SITE_BUTTONS = [
    {"id": "chat", "label": "Чат", "description": "Кнопка чата на главном экране"},
    {"id": "boards", "label": "Доски", "description": "Кнопка досок на главном экране"},
    {"id": "exams", "label": "Трекер пробников", "description": "Кнопка трекера пробников на главном экране"},
    {"id": "stats", "label": "Статистика", "description": "Кнопка статистики на главном экране"},
    {"id": "templates", "label": "Шаблон недели", "description": "Кнопка шаблона недели в настройках"},
    {"id": "settings", "label": "Настройки", "description": "Кнопка настроек на главном экране"},
    {"id": "admin", "label": "Админ-панель", "description": "Кнопка-щит для админов (у суперадмина остаётся всегда)"},
]

ALLOWED_SITE_BUTTONS = {b["id"] for b in SITE_BUTTONS}
SITE_HIDDEN_KEY = "hidden_buttons"


async def get_hidden_buttons(db: AsyncSession) -> list[str]:
    res = await db.execute(select(SiteSetting).where(SiteSetting.key == SITE_HIDDEN_KEY))
    row = res.scalar_one_or_none()
    if not row or not isinstance(row.value, dict):
        return []
    raw = row.value.get("ids") or []
    return [x for x in raw if x in ALLOWED_SITE_BUTTONS]


async def save_hidden_buttons(db: AsyncSession, hidden: list[str]) -> list[str]:
    clean = sorted({x for x in hidden if x in ALLOWED_SITE_BUTTONS})
    res = await db.execute(select(SiteSetting).where(SiteSetting.key == SITE_HIDDEN_KEY))
    row = res.scalar_one_or_none()
    if row:
        row.value = {"ids": clean}
    else:
        db.add(SiteSetting(key=SITE_HIDDEN_KEY, value={"ids": clean}))
    await db.commit()
    return clean


def site_buttons_payload(hidden: list[str]) -> dict:
    hidden_set = set(hidden)
    return {
        "hidden": list(hidden),
        "buttons": [
            {**b, "hidden": b["id"] in hidden_set}
            for b in SITE_BUTTONS
        ],
    }
