from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.db import get_db
from app.models import Session, User
from app.auth.deps import get_current_user, forbid_impersonation
from app.activity.utils import log_action
from uuid import UUID
from datetime import datetime, timezone

router = APIRouter(prefix="/sessions", tags=["sessions"])

@router.get("/")
async def list_sessions(current: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(Session).where(
            Session.user_id == current.id,
            Session.revoked_at.is_(None),
            Session.is_impersonation.is_(False),
        ).order_by(Session.last_active_at.desc())
    )
    sessions = result.scalars().all()
    return [
        {
            "id": str(s.id),
            "device_name": s.device_name,
            "device_type": s.device_type,
            "os": s.os,
            "browser": s.browser,
            "ip_address": s.ip_address,
            "country": s.country,
            "city": s.city,
            "created_at": s.created_at.isoformat(),
            "last_active_at": s.last_active_at.isoformat(),
        }
        for s in sessions
    ]

@router.delete("/{session_id}")
async def revoke_session(
    session_id: UUID,
    request: Request,
    current: User = Depends(get_current_user),
    _=Depends(forbid_impersonation),
    db: AsyncSession = Depends(get_db),
):
    session = await db.get(Session, session_id)
    if not session or session.user_id != current.id:
        raise HTTPException(404)
    session.revoked_at = datetime.now(timezone.utc)
    await log_action(request, db, "SESSION_REVOKE", entity_type="session", entity_id=str(session.id))
    await db.commit()
    return {"ok": True}
