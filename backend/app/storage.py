"""Хранилище загруженных файлов.

Поддерживает три бэкенда:
- db    (по умолчанию) — содержимое лежит в таблице uploaded_files. Переживает
  рестарты и редеплои на Render без платного диска и без доп. настроек.
- local — файлы в upload_dir (Docker-том / Render Persistent Disk).
- s3    — S3-совместимое объектное хранилище (Cloudflare R2, AWS S3, MinIO).

Наружу файлы всегда отдаются по одному и тому же адресу `/uploads/{name}`
через маршрут в main.py, поэтому старые ссылки в сообщениях продолжают работать.
"""
import asyncio
import mimetypes
from pathlib import Path

from sqlalchemy import select

from app.config import settings
from app.db import async_session
from app.models import UploadedFile


def storage_mode() -> str:
    mode = (settings.upload_storage or "db").strip().lower()
    s3_ready = bool(
        settings.s3_bucket
        and settings.s3_access_key_id
        and settings.s3_secret_access_key
    )
    if mode == "auto":
        return "s3" if s3_ready else "db"
    if mode == "s3":
        return "s3" if s3_ready else "db"
    if mode == "local":
        return "local"
    return "db"


def _s3_client():
    import boto3  # опциональная зависимость, нужна только для UPLOAD_STORAGE=s3
    from botocore.config import Config

    return boto3.client(
        "s3",
        endpoint_url=settings.s3_endpoint_url or None,
        aws_access_key_id=settings.s3_access_key_id,
        aws_secret_access_key=settings.s3_secret_access_key,
        region_name=settings.s3_region or "auto",
        config=Config(signature_version="s3v4", s3={"addressing_style": "path"}),
    )


def _s3_key(stored_name: str) -> str:
    prefix = (settings.s3_prefix or "").strip("/")
    return f"{prefix}/{stored_name}" if prefix else stored_name


def _local_path(stored_name: str) -> Path:
    return Path(settings.upload_dir) / stored_name


async def save_upload(stored_name: str, content: bytes, mime: str) -> str:
    """Сохраняет файл и возвращает его публичный URL (`/uploads/...`)."""
    mode = storage_mode()

    if mode == "s3":
        try:
            client = _s3_client()
            await asyncio.to_thread(
                client.put_object,
                Bucket=settings.s3_bucket,
                Key=_s3_key(stored_name),
                Body=content,
                ContentType=mime,
            )
            return f"/uploads/{stored_name}"
        except Exception as exc:
            print("--> [UPLOAD] S3 failed, falling back to DB:", exc)
            mode = "db"

    if mode == "local":
        upload_dir = Path(settings.upload_dir)
        upload_dir.mkdir(parents=True, exist_ok=True)
        (upload_dir / stored_name).write_bytes(content)
        return f"/uploads/{stored_name}"

    async with async_session() as db:
        existing = await db.get(UploadedFile, stored_name)
        if existing:
            existing.content = content
            existing.mime = mime
            existing.size = len(content)
        else:
            db.add(
                UploadedFile(
                    name=stored_name,
                    content=content,
                    mime=mime,
                    size=len(content),
                )
            )
        await db.commit()
    return f"/uploads/{stored_name}"


async def _load_db(stored_name: str) -> tuple[bytes, str] | None:
    try:
        async with async_session() as db:
            res = await db.execute(select(UploadedFile).where(UploadedFile.name == stored_name))
            row = res.scalar_one_or_none()
            if row:
                return bytes(row.content), row.mime or "application/octet-stream"
    except Exception as exc:
        print("--> [UPLOAD] DB read error:", exc)
    return None


def _load_local(stored_name: str) -> tuple[bytes, str] | None:
    path = _local_path(stored_name)
    try:
        if path.is_file():
            mime = mimetypes.guess_type(stored_name)[0] or "application/octet-stream"
            return path.read_bytes(), mime
    except Exception as exc:
        print("--> [UPLOAD] local read error:", exc)
    return None


async def _load_s3(stored_name: str) -> tuple[bytes, str] | None:
    try:
        client = _s3_client()
        obj = await asyncio.to_thread(
            client.get_object,
            Bucket=settings.s3_bucket,
            Key=_s3_key(stored_name),
        )
        data = await asyncio.to_thread(obj["Body"].read)
        mime = obj.get("ContentType") or "application/octet-stream"
        return data, mime
    except Exception as exc:
        print("--> [UPLOAD] S3 read failed:", exc)
    return None


async def load_upload(stored_name: str) -> tuple[bytes, str] | None:
    """Возвращает (содержимое, mime) из активного хранилища или резервного."""
    mode = storage_mode()
    if mode == "s3":
        found = await _load_s3(stored_name)
        if found:
            return found
    if mode == "local":
        found = _load_local(stored_name)
        if found:
            return found
        return await _load_db(stored_name)

    found = await _load_db(stored_name)
    if found:
        return found
    # Старые файлы, загруженные до включения хранения в БД, могли остаться на диске.
    return _load_local(stored_name)
