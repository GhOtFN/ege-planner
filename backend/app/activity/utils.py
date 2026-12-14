from app.models import ActivityEvent
from fastapi import Request
from sqlalchemy.ext.asyncio import AsyncSession
from uuid import UUID
from app.activity.userinfo import get_client_ip, parse_user_agent, geo_from_headers


def _to_uuid(value):
    if not value:
        return None
    try:
        return UUID(str(value))
    except (ValueError, TypeError):
        return None


async def log_action(
    request: Request, db: AsyncSession, action: str,
    entity_type: str = None, entity_id: str = None,
    before_state: dict = None, after_state: dict = None,
    status_code: int | None = None,
):
    # Если есть impersonator_id, значит действие совершает админ от имени юзера
    actor_id = _to_uuid(getattr(request.state, "impersonator_id", None)) or _to_uuid(getattr(request.state, "user_id", None))
    effective_user_id = _to_uuid(getattr(request.state, "user_id", None))
    is_impersonation = bool(getattr(request.state, "impersonator_id", None))
    ip = getattr(request.state, "client_ip", None) or get_client_ip(request)

    if not actor_id:
        return

    # Конвертируем строку в UUID, если она передана (иначе SQLAlchemy упадет с ошибкой)
    final_entity_id = None
    if entity_id:
        try:
            final_entity_id = UUID(str(entity_id))
        except ValueError:
            pass

    device = getattr(request.state, "device", None) or parse_user_agent(request.headers.get("User-Agent"))
    geo = getattr(request.state, "geo", None) or geo_from_headers(request.headers)

    event = ActivityEvent(
        actor_id=actor_id, 
        effective_user_id=effective_user_id,
        action=action, 
        entity_type=entity_type, 
        entity_id=final_entity_id,
        before_state=before_state, 
        after_state=after_state,
        is_impersonation=is_impersonation, 
        ip_address=ip,
        user_agent=request.headers.get("User-Agent"),
        country=geo.get("country"),
        region=geo.get("region"),
        city=geo.get("city"),
        device_type=device.get("device_type"),
        device_name=device.get("device_name"),
        os=device.get("os"),
        browser=device.get("browser"),
        method=request.method,
        path=request.url.path,
        status_code=status_code,
        session_id=getattr(request.state, "session_id", None),
    )
    db.add(event)
