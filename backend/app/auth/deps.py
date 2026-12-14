from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from sqlalchemy.ext.asyncio import AsyncSession
from uuid import UUID
from app.db import get_db
from app.models import User
from app.auth.jwt import decode_access

security = HTTPBearer(auto_error=False)

async def get_current_user(
    request: Request,
    creds: HTTPAuthorizationCredentials | None = Depends(security),
    db: AsyncSession = Depends(get_db),
) -> User:
    token = creds.credentials if creds else request.cookies.get("access_token")
    if not token:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not authenticated")
    
    payload = decode_access(token)
    if not payload:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid token")

    try:
        user_id = UUID(str(payload["sub"]))
    except (KeyError, ValueError, TypeError):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid token")

    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "User not found")
    
    request.state.user_id = user.id
    request.state.impersonator_id = payload.get("impersonator_id")
    
    return user

async def require_admin(current: User = Depends(get_current_user)) -> User:
    if current.role not in ("admin", "superadmin"):
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    return current

async def require_superadmin(current: User = Depends(get_current_user)) -> User:
    if current.role != "superadmin":
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    return current

async def forbid_impersonation(request: Request):
    if getattr(request.state, "impersonator_id", None):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Действие запрещено в режиме имперсонации")
