from pydantic_settings import BaseSettings
import time

APP_START_TIME = time.time()

class Settings(BaseSettings):
    database_url: str
    jwt_secret: str
    refresh_secret: str
    telegram_bot_token: str = ""
    # Необязательно: username бота для входа через Telegram. Если пусто — берётся через getMe().
    telegram_bot_username: str = ""
    bootstrap_superadmin_email: str = ""
    bootstrap_superadmin_password: str = ""
    frontend_url: str = "http://localhost:3000"
    vapid_public_key: str = ""
    vapid_private_key: str = ""
    vapid_subject: str = "mailto:admin@example.com"
    # Внешнее определение гео по IP (ipwho.is). Можно отключить переменной GEOIP_ENABLED=false
    geoip_enabled: bool = True
    # Куда складывать файлы из чатов.
    # db    — в таблицу uploaded_files (по умолчанию: переживает рестарты и деплои на Render)
    # local — в папку upload_dir на диске (для Docker-тома / Render Disk)
    # s3    — в S3-совместимое хранилище (Cloudflare R2, MinIO, AWS S3)
    upload_storage: str = "db"
    upload_dir: str = "uploads"
    s3_endpoint_url: str = ""
    s3_bucket: str = ""
    s3_access_key_id: str = ""
    s3_secret_access_key: str = ""
    s3_region: str = "auto"
    s3_prefix: str = "chats"

    class Config:
        env_file = ".env"

settings = Settings()
