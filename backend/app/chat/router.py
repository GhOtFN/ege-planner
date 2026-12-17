import asyncio
import mimetypes
import uuid
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile, WebSocket, WebSocketDisconnect
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.jwt import decode_access
from app.chat.crypto import decrypt_text, encrypt_text, new_encryption_key
from app.chat.schemas import (
    ChatMessageCreate,
    ChatMessageUpdate,
    ChatSettingsUpdate,
    ContactAliasUpdate,
    ConversationUpdate,
    DirectConversationCreate,
    GroupConversationCreate,
)
from app.chat.ws import manager
from app.storage import save_upload
from app.scheduler import send_push_to_user
from app.db import async_session, get_db
from app.models import (
    ChatAttachment,
    ChatMessage,
    ContactAlias,
    Conversation,
    ConversationMember,
    User,
)

router = APIRouter(prefix="/chat", tags=["chat"])

MAX_UPLOAD_BYTES = 50 * 1024 * 1024


def _user_dict(user: User) -> dict:
    return {
        "id": str(user.id),
        "username": user.username,
        "email": user.email,
        "avatar_url": user.avatar_url,
    }


def _display_name(user: User) -> str:
    return user.username or user.email or str(user.id)


def _attachment_dict(att: ChatAttachment) -> dict:
    return {
        "id": str(att.id),
        "url": att.url,
        "name": att.name,
        "mime": att.mime,
        "size": att.size,
        "kind": att.kind,
    }


async def _conversation_member_ids(db: AsyncSession, conversation_id: UUID) -> list[UUID]:
    res = await db.execute(
        select(ConversationMember.user_id).where(ConversationMember.conversation_id == conversation_id)
    )
    return [row[0] for row in res.all()]


async def _require_member(db: AsyncSession, conversation_id: UUID, user_id: UUID) -> ConversationMember:
    res = await db.execute(
        select(ConversationMember).where(
            ConversationMember.conversation_id == conversation_id,
            ConversationMember.user_id == user_id,
        )
    )
    member = res.scalar_one_or_none()
    if not member:
        raise HTTPException(404, "Чат не найден")
    return member


async def _serialize_messages(
    db: AsyncSession,
    conv: Conversation,
    messages: list[ChatMessage],
    admin: bool = False,
) -> list[dict]:
    if not messages:
        return []

    message_ids = [m.id for m in messages]
    attachments_res = await db.execute(
        select(ChatAttachment)
        .where(ChatAttachment.message_id.in_(message_ids))
        .order_by(ChatAttachment.created_at)
    )
    attachments_map: dict = defaultdict(list)
    for att in attachments_res.scalars().all():
        attachments_map[att.message_id].append(_attachment_dict(att))

    sender_ids = {m.sender_id for m in messages}
    users_res = await db.execute(select(User).where(User.id.in_(sender_ids)))
    users_map = {u.id: u for u in users_res.scalars().all()}

    result = []
    for message in messages:
        sender = users_map.get(message.sender_id)
        item = {
            "id": str(message.id),
            "conversation_id": str(message.conversation_id),
            "sender": _user_dict(sender) if sender else {"id": str(message.sender_id)},
            "content": decrypt_text(conv.encryption_key, message.encrypted_content),
            "created_at": message.created_at.isoformat() if message.created_at else None,
            "edited_at": message.edited_at.isoformat() if message.edited_at else None,
            "attachments": attachments_map.get(message.id, []),
        }
        if admin:
            # Полная история для суперадмина: удалённые и изменённые сообщения.
            original = None
            if message.original_encrypted_content:
                original = decrypt_text(conv.encryption_key, message.original_encrypted_content)
            item["deleted_at"] = message.deleted_at.isoformat() if message.deleted_at else None
            item["original_content"] = original
            item["is_deleted"] = message.deleted_at is not None
            item["is_edited"] = message.edited_at is not None
        result.append(item)
    return result


async def _conversation_payload(
    db: AsyncSession,
    conv: Conversation,
    current_id: UUID,
    members: list[tuple[ConversationMember, User]] | None = None,
    unread: int | None = None,
) -> dict:
    if members is None:
        res = await db.execute(
            select(ConversationMember, User)
            .join(User, ConversationMember.user_id == User.id)
            .where(ConversationMember.conversation_id == conv.id)
        )
        members = list(res.all())

    member_payload = [
        {
            "id": str(user.id),
            "username": user.username,
            "email": user.email,
            "avatar_url": user.avatar_url,
            "role": membership.role,
        }
        for membership, user in members
    ]

    title = conv.title
    if conv.type == "direct":
        other = next((u for _, u in members if u.id != current_id), None)
        title = _display_name(other) if other else "Личный чат"
    elif not title:
        title = ", ".join(_display_name(u) for _, u in members if u.id != current_id) or "Группа"

    if unread is None:
        membership = next((m for m, u in members if u.id == current_id), None)
        query = select(func.count(ChatMessage.id)).where(
            ChatMessage.conversation_id == conv.id,
            ChatMessage.sender_id != current_id,
            ChatMessage.deleted_at.is_(None),
        )
        if membership and membership.last_read_at:
            query = query.where(ChatMessage.created_at > membership.last_read_at)
        unread = (await db.execute(query)).scalar() or 0

    last_res = await db.execute(
        select(ChatMessage)
        .where(
            ChatMessage.conversation_id == conv.id,
            ChatMessage.deleted_at.is_(None),
        )
        .order_by(ChatMessage.created_at.desc())
        .limit(1)
    )
    last_message = last_res.scalar_one_or_none()
    last_payload = None
    if last_message:
        serialized = await _serialize_messages(db, conv, [last_message])
        last_payload = serialized[0] if serialized else None

    return {
        "id": str(conv.id),
        "type": conv.type,
        "title": title,
        "avatar_url": conv.avatar_url,
        "created_by": str(conv.created_by),
        "created_at": conv.created_at.isoformat() if conv.created_at else None,
        "updated_at": conv.updated_at.isoformat() if conv.updated_at else None,
        "members": member_payload,
        "last_message": last_payload,
        "unread": unread,
    }


async def _push_chat_notifications(member_ids: list[UUID], title: str, body: str) -> None:
    for user_id in member_ids:
        try:
            await send_push_to_user(user_id, title, body[:240], url="/chat")
        except Exception as exc:
            print("--> [CHAT PUSH ERROR]", exc)


async def _peer_ids(db: AsyncSession, user_id: UUID) -> list[UUID]:
    """Все пользователи, с которыми у пользователя есть общие чаты."""
    own_convs = select(ConversationMember.conversation_id).where(ConversationMember.user_id == user_id)
    res = await db.execute(
        select(ConversationMember.user_id)
        .where(ConversationMember.conversation_id.in_(own_convs))
        .distinct()
    )
    return [row[0] for row in res.all() if row[0] != user_id]


@router.get("/conversations")
async def list_conversations(
    current: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    memberships_res = await db.execute(
        select(ConversationMember).where(ConversationMember.user_id == current.id)
    )
    memberships = memberships_res.scalars().all()
    if not memberships:
        return []

    conv_ids = [m.conversation_id for m in memberships]
    convs_res = await db.execute(
        select(Conversation)
        .where(Conversation.id.in_(conv_ids))
        .order_by(Conversation.updated_at.desc())
    )
    convs = convs_res.scalars().all()

    all_members_res = await db.execute(
        select(ConversationMember, User)
        .join(User, ConversationMember.user_id == User.id)
        .where(ConversationMember.conversation_id.in_(conv_ids))
    )
    members_map: dict = defaultdict(list)
    for membership, user in all_members_res.all():
        members_map[membership.conversation_id].append((membership, user))

    result = []
    for conv in convs:
        members = members_map.get(conv.id, [])
        membership = next((m for m in memberships if m.conversation_id == conv.id), None)
        unread_query = select(func.count(ChatMessage.id)).where(
            ChatMessage.conversation_id == conv.id,
            ChatMessage.sender_id != current.id,
            ChatMessage.deleted_at.is_(None),
        )
        if membership and membership.last_read_at:
            unread_query = unread_query.where(ChatMessage.created_at > membership.last_read_at)
        unread = (await db.execute(unread_query)).scalar() or 0
        result.append(await _conversation_payload(db, conv, current.id, members, unread))
    return result


@router.post("/conversations/direct")
async def create_direct_conversation(
    data: DirectConversationCreate,
    current: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    target = None
    if data.user_id:
        target = await db.get(User, data.user_id)
    elif data.username:
        res = await db.execute(
            select(User).where(
                or_(
                    func.lower(User.username) == data.username.strip().lower(),
                    func.lower(User.email) == data.username.strip().lower(),
                )
            )
        )
        target = res.scalar_one_or_none()
    if not target:
        raise HTTPException(404, "Пользователь не найден")
    if target.id == current.id:
        raise HTTPException(400, "Нельзя начать чат с самим собой")

    sub1 = select(ConversationMember.conversation_id).where(ConversationMember.user_id == current.id)
    sub2 = select(ConversationMember.conversation_id).where(ConversationMember.user_id == target.id)
    existing_res = await db.execute(
        select(Conversation)
        .where(
            Conversation.type == "direct",
            Conversation.id.in_(sub1),
            Conversation.id.in_(sub2),
        )
        .order_by(Conversation.created_at.asc())
        .limit(1)
    )
    existing = existing_res.scalars().first()
    if existing:
        return await _conversation_payload(db, existing, current.id)

    conv = Conversation(
        type="direct",
        title=None,
        created_by=current.id,
        encryption_key=new_encryption_key(),
        created_at=datetime.now(timezone.utc),
        updated_at=datetime.now(timezone.utc),
    )
    db.add(conv)
    await db.flush()
    db.add(ConversationMember(conversation_id=conv.id, user_id=current.id, role="owner"))
    db.add(ConversationMember(conversation_id=conv.id, user_id=target.id, role="member"))
    await db.commit()
    await db.refresh(conv)

    payload = await _conversation_payload(db, conv, current.id)
    await manager.send_to_users([current.id, target.id], {"type": "conversation_created", "conversation": payload})
    return payload


@router.post("/conversations/group")
async def create_group_conversation(
    data: GroupConversationCreate,
    current: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    title = data.title.strip()
    if not title:
        raise HTTPException(400, "Название группы не может быть пустым")

    member_ids = list(dict.fromkeys(data.member_ids or []))
    users_res = await db.execute(select(User).where(User.id.in_(member_ids)))
    users = users_res.scalars().all()
    if len(users) != len(member_ids):
        raise HTTPException(400, "Некоторые пользователи не найдены")

    conv = Conversation(
        type="group",
        title=title,
        created_by=current.id,
        encryption_key=new_encryption_key(),
        created_at=datetime.now(timezone.utc),
        updated_at=datetime.now(timezone.utc),
    )
    db.add(conv)
    await db.flush()
    db.add(ConversationMember(conversation_id=conv.id, user_id=current.id, role="owner"))
    for user in users:
        if user.id != current.id:
            db.add(ConversationMember(conversation_id=conv.id, user_id=user.id, role="member"))
    await db.commit()
    await db.refresh(conv)

    payload = await _conversation_payload(db, conv, current.id)
    ids = [current.id] + [user.id for user in users if user.id != current.id]
    await manager.send_to_users(ids, {"type": "conversation_created", "conversation": payload})
    return payload


@router.get("/conversations/{conversation_id}/messages")
async def list_messages(
    conversation_id: UUID,
    before: datetime | None = None,
    limit: int = Query(50, ge=1, le=100),
    current: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await _require_member(db, conversation_id, current.id)
    conv = await db.get(Conversation, conversation_id)
    if not conv:
        raise HTTPException(404, "Чат не найден")

    query = select(ChatMessage).where(
        ChatMessage.conversation_id == conversation_id,
        ChatMessage.deleted_at.is_(None),
    )
    if before:
        query = query.where(ChatMessage.created_at < before)
    query = query.order_by(ChatMessage.created_at.desc()).limit(limit)
    res = await db.execute(query)
    messages = list(reversed(res.scalars().all()))
    return await _serialize_messages(db, conv, messages)


@router.post("/conversations/{conversation_id}/messages")
async def send_message(
    conversation_id: UUID,
    data: ChatMessageCreate,
    current: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    member = await _require_member(db, conversation_id, current.id)
    conv = await db.get(Conversation, conversation_id)
    if not conv:
        raise HTTPException(404, "Чат не найден")

    content = (data.content or "").strip()
    attachment_ids = list(dict.fromkeys(data.attachment_ids or []))
    attachments: list[ChatAttachment] = []
    if attachment_ids:
        att_res = await db.execute(
            select(ChatAttachment).where(
                ChatAttachment.id.in_(attachment_ids),
                ChatAttachment.uploader_id == current.id,
                ChatAttachment.message_id.is_(None),
            )
        )
        attachments = att_res.scalars().all()
        if len(attachments) != len(attachment_ids):
            raise HTTPException(400, "Некоторые файлы не найдены или уже отправлены")
    if not content and not attachments:
        raise HTTPException(400, "Сообщение не может быть пустым")

    message = ChatMessage(
        conversation_id=conv.id,
        sender_id=current.id,
        encrypted_content=encrypt_text(conv.encryption_key, content),
        created_at=datetime.now(timezone.utc),
    )
    db.add(message)
    await db.flush()

    for att in attachments:
        att.message_id = message.id

    now = datetime.now(timezone.utc)
    conv.updated_at = now
    member.last_read_at = now
    await db.commit()
    await db.refresh(message)

    serialized = await _serialize_messages(db, conv, [message])
    payload = serialized[0]
    member_ids = await _conversation_member_ids(db, conv.id)
    await manager.send_to_users(member_ids, {
        "type": "new_message",
        "conversation_id": str(conv.id),
        "message": payload,
    })

    # Push-уведомление собеседникам (если у них подключены уведомления).
    other_ids = [uid for uid in member_ids if uid != current.id]
    if other_ids and getattr(conv, "muted_push", True):
        sender_name = _display_name(current)
        if conv.type == "group" and conv.title:
            push_title = f"{conv.title} · {sender_name}"
        else:
            push_title = sender_name
        if content:
            push_body = content
        else:
            kinds = {att.kind for att in attachments}
            if "video_note" in kinds:
                push_body = "🎥 Видеокружок"
            elif "image" in kinds:
                push_body = "📷 Фото"
            elif "video" in kinds:
                push_body = "🎬 Видео"
            else:
                push_body = "📎 Файл"
        asyncio.create_task(_push_chat_notifications(other_ids, push_title, push_body))
    return payload


@router.patch("/messages/{message_id}")
async def edit_message(
    message_id: UUID,
    data: ChatMessageUpdate,
    current: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    message = await db.get(ChatMessage, message_id)
    if not message or message.deleted_at is not None:
        raise HTTPException(404, "Сообщение не найдено")
    if message.sender_id != current.id:
        raise HTTPException(403, "Можно редактировать только свои сообщения")

    content = (data.content or "").strip()
    if not content:
        raise HTTPException(400, "Сообщение не может быть пустым")

    conv = await db.get(Conversation, message.conversation_id)
    if not conv:
        raise HTTPException(404, "Чат не найден")

    # Если текст не изменился — не помечаем сообщение как «изменено».
    old_content = decrypt_text(conv.encryption_key, message.encrypted_content)
    if content == old_content:
        serialized = await _serialize_messages(db, conv, [message])
        return serialized[0]

    if not message.original_encrypted_content:
        message.original_encrypted_content = message.encrypted_content
    message.encrypted_content = encrypt_text(conv.encryption_key, content)
    message.edited_at = datetime.now(timezone.utc)
    conv.updated_at = message.edited_at
    await db.commit()
    await db.refresh(message)

    serialized = await _serialize_messages(db, conv, [message])
    payload = serialized[0]
    member_ids = await _conversation_member_ids(db, conv.id)
    await manager.send_to_users(member_ids, {
        "type": "message_updated",
        "conversation_id": str(conv.id),
        "message": payload,
    })
    return payload


@router.delete("/messages/{message_id}")
async def delete_message(
    message_id: UUID,
    current: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Мягкое удаление сообщения (история остаётся доступна суперадмину)."""
    message = await db.get(ChatMessage, message_id)
    if not message or message.deleted_at is not None:
        raise HTTPException(404, "Сообщение не найдено")
    if message.sender_id != current.id and current.role not in ("admin", "superadmin"):
        raise HTTPException(403, "Можно удалять только свои сообщения")

    conv = await db.get(Conversation, message.conversation_id)
    if not conv:
        raise HTTPException(404, "Чат не найден")

    now = datetime.now(timezone.utc)
    message.deleted_at = now
    conv.updated_at = now
    await db.commit()

    member_ids = await _conversation_member_ids(db, conv.id)
    await manager.send_to_users(member_ids, {
        "type": "message_deleted",
        "conversation_id": str(conv.id),
        "message_id": str(message.id),
    })
    return {"ok": True}


@router.patch("/conversations/{conversation_id}")
async def update_conversation(
    conversation_id: UUID,
    data: ConversationUpdate,
    current: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Создатель группы может изменить её название."""
    conv = await db.get(Conversation, conversation_id)
    if not conv:
        raise HTTPException(404, "Чат не найден")
    await _require_member(db, conversation_id, current.id)
    if conv.type != "group":
        raise HTTPException(400, "Название можно менять только у группы")
    if conv.created_by != current.id:
        raise HTTPException(403, "Название группы может менять только её создатель")
    title = (data.title or "").strip()[:100]
    if not title:
        raise HTTPException(400, "Название группы не может быть пустым")
    conv.title = title
    conv.updated_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(conv)

    payload = await _conversation_payload(db, conv, current.id)
    member_ids = await _conversation_member_ids(db, conv.id)
    await manager.send_to_users(member_ids, {"type": "conversation_updated", "conversation": payload})
    return payload


@router.post("/conversations/{conversation_id}/avatar")
async def upload_conversation_avatar(
    conversation_id: UUID,
    file: UploadFile = File(...),
    current: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Создатель группы может сменить аватарку группы."""
    conv = await db.get(Conversation, conversation_id)
    if not conv:
        raise HTTPException(404, "Чат не найден")
    await _require_member(db, conversation_id, current.id)
    if conv.type != "group":
        raise HTTPException(400, "Аватарка есть только у групп")
    if conv.created_by != current.id:
        raise HTTPException(403, "Аватарку группы может менять только её создатель")

    content = await file.read()
    if len(content) > 5 * 1024 * 1024:
        raise HTTPException(413, "Аватарка больше 5 МБ")
    original_name = file.filename or "group-avatar"
    suffix = Path(original_name).suffix.lower()[:10]
    suffix = "".join(ch for ch in suffix if ch.isalnum() or ch in "._-") or ".jpg"
    mime = file.content_type or mimetypes.guess_type(original_name)[0] or "image/jpeg"
    if not (mime.startswith("image/") or suffix == ".svg"):
        raise HTTPException(400, "Аватарка должна быть изображением")
    stored_name = f"group-{conv.id.hex}-{uuid.uuid4().hex[:8]}{suffix}"
    url = await save_upload(stored_name, content, mime)
    conv.avatar_url = url
    conv.updated_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(conv)

    payload = await _conversation_payload(db, conv, current.id)
    member_ids = await _conversation_member_ids(db, conv.id)
    await manager.send_to_users(member_ids, {"type": "conversation_updated", "conversation": payload})
    return payload


@router.get("/aliases")
async def list_contact_aliases(
    current: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Личные имена собеседников (видны только их автору)."""
    res = await db.execute(select(ContactAlias).where(ContactAlias.owner_id == current.id))
    return [
        {"target_id": str(row.target_id), "alias": row.alias}
        for row in res.scalars().all()
    ]


@router.put("/aliases/{target_id}")
async def set_contact_alias(
    target_id: UUID,
    data: ContactAliasUpdate,
    current: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    if target_id == current.id:
        raise HTTPException(400, "Нельзя переименовать самого себя")
    target = await db.get(User, target_id)
    if not target:
        raise HTTPException(404, "Пользователь не найден")
    alias = (data.alias or "").strip()[:64]
    if not alias:
        raise HTTPException(400, "Имя не может быть пустым")
    res = await db.execute(
        select(ContactAlias).where(
            ContactAlias.owner_id == current.id,
            ContactAlias.target_id == target_id,
        )
    )
    row = res.scalar_one_or_none()
    if row:
        row.alias = alias
    else:
        db.add(ContactAlias(owner_id=current.id, target_id=target_id, alias=alias))
    await db.commit()
    return {"target_id": str(target_id), "alias": alias}


@router.delete("/aliases/{target_id}")
async def delete_contact_alias(
    target_id: UUID,
    current: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    res = await db.execute(
        select(ContactAlias).where(
            ContactAlias.owner_id == current.id,
            ContactAlias.target_id == target_id,
        )
    )
    row = res.scalar_one_or_none()
    if row:
        await db.delete(row)
        await db.commit()
    return {"ok": True}


@router.post("/conversations/{conversation_id}/read")
async def mark_read(
    conversation_id: UUID,
    current: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    member = await _require_member(db, conversation_id, current.id)
    member.last_read_at = datetime.now(timezone.utc)
    await db.commit()
    return {"ok": True}


@router.post("/upload")
async def upload_file(
    file: UploadFile = File(...),
    as_note: bool = Form(False),
    current: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    content = await file.read()
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "Файл больше 50 МБ")

    original_name = file.filename or "file"
    raw_suffix = Path(original_name).suffix[:16]
    suffix = "".join(ch for ch in raw_suffix if ch.isalnum() or ch in "._-")
    stored_name = f"{uuid.uuid4().hex}{suffix}"
    mime = file.content_type or mimetypes.guess_type(original_name)[0] or "application/octet-stream"
    url = await save_upload(stored_name, content, mime)
    if mime.startswith("image/"):
        kind = "image"
    elif mime.startswith("video/"):
        # Кружок — короткое видео из камеры, которое показывается круглым.
        kind = "video_note" if as_note else "video"
    elif mime == "application/pdf" or original_name.lower().endswith(".pdf"):
        kind = "pdf"
    else:
        kind = "file"

    attachment = ChatAttachment(
        uploader_id=current.id,
        url=url,
        name=original_name,
        mime=mime,
        size=len(content),
        kind=kind,
    )
    db.add(attachment)
    await db.commit()
    await db.refresh(attachment)
    return _attachment_dict(attachment)


@router.get("/users")
async def search_users(
    q: str = "",
    current: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    query = select(User).where(User.id != current.id)
    needle = q.strip().lower()
    if needle:
        like = f"%{needle}%"
        query = query.where(
            or_(
                func.lower(User.username).like(like),
                func.lower(User.email).like(like),
            )
        )
    query = query.order_by(User.username.asc().nullslast(), User.email.asc().nullslast()).limit(30)
    res = await db.execute(query)
    return [
        {
            "id": str(user.id),
            "username": user.username,
            "email": user.email,
            "avatar_url": user.avatar_url,
            "display": _display_name(user),
        }
        for user in res.scalars().all()
    ]


@router.get("/settings")
async def get_chat_settings(current: User = Depends(get_current_user)):
    return current.chat_settings or {}


@router.put("/settings")
async def update_chat_settings(
    data: ChatSettingsUpdate,
    current: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    current.chat_settings = data.settings
    await db.commit()
    return current.chat_settings


@router.post("/avatar")
async def upload_avatar(
    file: UploadFile = File(...),
    current: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Загрузка аватарки пользователя для отображения в чатах."""
    content = await file.read()
    if len(content) > 5 * 1024 * 1024:
        raise HTTPException(413, "Аватарка больше 5 МБ")
    original_name = file.filename or "avatar"
    suffix = Path(original_name).suffix.lower()[:10]
    suffix = "".join(ch for ch in suffix if ch.isalnum() or ch in "._-") or ".jpg"
    mime = file.content_type or mimetypes.guess_type(original_name)[0] or "image/jpeg"
    if not (mime.startswith("image/") or suffix == ".svg"):
        raise HTTPException(400, "Аватарка должна быть изображением")
    stored_name = f"avatar-{current.id.hex}-{uuid.uuid4().hex[:8]}{suffix}"
    url = await save_upload(stored_name, content, mime)
    current.avatar_url = url
    await db.commit()

    # Сообщаем собеседникам, чтобы новая аватарка сразу появилась у них в чате.
    peers = await _peer_ids(db, current.id)
    if peers:
        await manager.send_to_users(peers, {
            "type": "avatar_updated",
            "user_id": str(current.id),
            "avatar_url": url,
        })
    return {"avatar_url": url}


@router.websocket("/ws")
async def chat_websocket(websocket: WebSocket, token: str = Query(...)):
    payload = decode_access(token)
    if not payload:
        await websocket.close(code=1008)
        return
    try:
        user_id = UUID(str(payload["sub"]))
    except (KeyError, ValueError, TypeError):
        await websocket.close(code=1008)
        return

    async with async_session() as db:
        user = await db.get(User, user_id)
        if not user:
            await websocket.close(code=1008)
            return
        display = _display_name(user)

    await manager.connect(user_id, websocket)
    try:
        await websocket.send_json({"type": "connected", "user_id": str(user_id)})
        while True:
            data = await websocket.receive_json()
            event_type = data.get("type")
            if event_type == "ping":
                await websocket.send_json({"type": "pong"})
            elif event_type == "typing":
                try:
                    conv_id = UUID(str(data.get("conversation_id")))
                except (ValueError, TypeError):
                    continue
                async with async_session() as db:
                    res = await db.execute(
                        select(ConversationMember).where(
                            ConversationMember.conversation_id == conv_id,
                            ConversationMember.user_id == user_id,
                        )
                    )
                    if not res.scalar_one_or_none():
                        continue
                    ids = await _conversation_member_ids(db, conv_id)
                await manager.send_to_users(
                    [uid for uid in ids if uid != user_id],
                    {"type": "typing", "conversation_id": str(conv_id), "user": display},
                )
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        manager.disconnect(user_id, websocket)
